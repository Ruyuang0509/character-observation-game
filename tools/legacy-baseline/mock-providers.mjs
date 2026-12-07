/*
 * The normal-mode decision logic below is ported verbatim from each writer's
 * apps/web/src/mock-provider.ts. Type annotations and the unused error modes
 * are the only omissions. Keeping the writer variants explicit is
 * intentional: 42d04b5 changed option flattening, repair hashing, and
 * item-mode preference; 3927395 retained that exact normal-mode logic.
 */

function digestNumber(value) {
  let result = 2166136261;
  for (const character of value) {
    result ^= character.charCodeAt(0);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}

function baseOutput() {
  return {
    action_type: "wait",
    target_id: "none",
    affordance_id: "none",
    item_id: "none",
    item_mode: "none",
    utterance: "",
    tone: "none",
    share_fact_id: "none",
    wait_minutes: 5,
    intent: "先觀察一下周遭的情況",
    appraisal: { target_id: "none", feeling: "none" },
    desired_but_unavailable: "",
  };
}

function chooseAction87(context) {
  const seed = digestNumber(context.context_digest);
  const talk = context.legal_actions.find((entry) => entry.action_type === "talk_to");
  const pool = talk !== undefined && seed % 3 !== 0 ? [talk] : context.legal_actions;
  const action = pool[seed % pool.length] ?? context.legal_actions[0];
  if (action === undefined) throw new Error("決策情境沒有合法動作。");
  const option = action.options[(seed >>> 3) % action.options.length] ?? action.options[0];
  if (option === undefined) throw new Error("合法動作沒有選項。");
  return { action, option };
}

function normalOutput87(context, repair) {
  const { action, option } = chooseAction87(context);
  const output = baseOutput();
  const knownFact = context.known_facts[digestNumber(context.context_digest) % Math.max(1, context.known_facts.length)];
  const other = context.relationships_view[0];
  const phrases = {
    chr_xiaoqing: ["……你也還醒著嗎？", "我先把這裡整理好，再休息。", "抱歉，我剛才有點走神。"],
    chr_azhe: ["你們有需要幫忙就說。", "這時間還不算太晚吧？", "先把事情說清楚比較快。"],
    chr_wenwen: ["外面的雨好像小一點了欸。", "要不要一起在客廳坐一下吧？", "沒關係，我可以慢慢聽。"],
  };
  const actorPhrases = phrases[context.actor_id] ?? ["我想先看看現在的情況。"];
  const phrase = actorPhrases[digestNumber(context.context_digest) % actorPhrases.length] ?? actorPhrases[0] ?? "我在這裡。";
  const common = {
    ...output,
    action_type: action.action_type,
    target_id: option.target_id,
    wait_minutes: action.action_type === "wait" ? 5 : 0,
    intent: repair === undefined ? "留意室友接下來的反應" : "換一個確實做得到的行動",
  };
  if (action.action_type === "talk_to") {
    return {
      ...common,
      utterance: phrase,
      tone: context.actor_id === "chr_azhe" ? "neutral" : "warm",
      share_fact_id: knownFact !== undefined && digestNumber(context.context_digest) % 4 === 0
        ? knownFact.fact_id
        : "none",
      appraisal: other === undefined
        ? output.appraisal
        : { target_id: other.character_id, feeling: "warmer" },
    };
  }
  if (action.action_type === "interact_with") {
    return { ...common, affordance_id: option.affordance_ids?.[0] ?? "none" };
  }
  if (action.action_type === "use_item") {
    const itemMode = option.item_modes?.[0] ?? "consume";
    return {
      ...common,
      item_id: option.item_ids?.[0] ?? "none",
      item_mode: itemMode,
    };
  }
  return common;
}

function offeredChoices42(context) {
  return context.legal_actions.flatMap((action) =>
    action.options.map((option) => ({ action, option })));
}

function chooseAction42(context, repair) {
  const seed = digestNumber(context.context_digest + (repair === undefined
    ? ""
    : `|${repair.kind}|${repair.details.join("|")}`));
  const choices = offeredChoices42(context);
  const talkChoices = choices.filter((choice) => choice.action.action_type === "talk_to");
  const pool = talkChoices.length > 0 && seed % 3 !== 0 ? talkChoices : choices;
  const choice = pool[seed % pool.length];
  if (choice === undefined) throw new Error("決策情境沒有可執行的動作。");
  return choice;
}

function normalOutput42(context, repair) {
  const { action, option } = chooseAction42(context, repair);
  const output = baseOutput();
  const knownFact = context.known_facts[digestNumber(context.context_digest) % Math.max(1, context.known_facts.length)];
  const other = context.relationships_view[0];
  const phrases = {
    chr_xiaoqing: ["……你也還醒著嗎？", "我先把這裡整理好，再休息。", "抱歉，我剛才有點走神。"],
    chr_azhe: ["你們有需要幫忙就說。", "這時間還不算太晚吧？", "先把事情說清楚比較快。"],
    chr_wenwen: ["外面的雨好像小一點了欸。", "要不要一起在客廳坐一下吧？", "沒關係，我可以慢慢聽。"],
  };
  const actorPhrases = phrases[context.actor_id] ?? ["我想先看看現在的情況。"];
  const phrase = actorPhrases[digestNumber(context.context_digest) % actorPhrases.length] ?? actorPhrases[0] ?? "我在這裡。";
  const common = {
    ...output,
    action_type: action.action_type,
    target_id: option.target_id,
    wait_minutes: action.action_type === "wait" ? 5 : 0,
    intent: repair === undefined ? "留意室友接下來的反應" : "換一個確實做得到的行動",
  };
  if (action.action_type === "talk_to") {
    return {
      ...common,
      utterance: phrase,
      tone: context.actor_id === "chr_azhe" ? "neutral" : "warm",
      share_fact_id: knownFact !== undefined && digestNumber(context.context_digest) % 4 === 0
        ? knownFact.fact_id
        : "none",
      appraisal: other === undefined
        ? output.appraisal
        : { target_id: other.character_id, feeling: "warmer" },
    };
  }
  if (action.action_type === "interact_with") {
    return { ...common, affordance_id: option.affordance_ids?.[0] ?? "none" };
  }
  if (action.action_type === "use_item") {
    const itemModes = option.item_modes ?? [];
    const itemMode = itemModes.includes("give")
      ? "give"
      : itemModes.includes("place")
        ? "place"
        : itemModes.includes("consume")
          ? "consume"
          : "none";
    return {
      ...common,
      item_id: option.item_ids?.[0] ?? "none",
      item_mode: itemMode,
    };
  }
  return common;
}

export function mockOutput(writerCommit, context, repair) {
  if (writerCommit === "87c5eda") return normalOutput87(context, repair);
  if (writerCommit === "42d04b5" || writerCommit === "3927395") {
    return normalOutput42(context, repair);
  }
  throw new Error(`Unsupported legacy writer: ${writerCommit}`);
}
