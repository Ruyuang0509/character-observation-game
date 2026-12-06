import type { DecisionContext, LegalAction, ModelOutput } from "@cog/contracts";

import type { ProposalProvider, ProviderResult, RepairInstruction } from "./provider.js";

export type MockMode =
  | "normal"
  | "chaotic"
  | "refusal"
  | "timeout"
  | "auth"
  | "quota"
  | "rate_limited";

function digestNumber(value: string): number {
  let result = 2166136261;
  for (const character of value) {
    result ^= character.charCodeAt(0);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}

function baseOutput(): ModelOutput {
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

function offeredChoices(context: DecisionContext): Array<{
  action: LegalAction;
  option: LegalAction["options"][number];
}> {
  return context.legal_actions.flatMap((action) =>
    action.options.map((option) => ({ action, option })));
}

function chooseAction(
  context: DecisionContext,
  repair?: RepairInstruction,
): { action: LegalAction; option: LegalAction["options"][number] } {
  const seed = digestNumber(context.context_digest + (repair === undefined
    ? ""
    : `|${repair.kind}|${repair.details.join("|")}`));
  const choices = offeredChoices(context);
  const talkChoices = choices.filter((choice) => choice.action.action_type === "talk_to");
  const nonReservingChoices = choices.filter((choice) =>
    choice.action.action_type === "wait"
      || (choice.action.action_type === "move_to"
        && choice.option.target_id.startsWith("loc_")));
  const hasCompany = context.visible_state.characters_present.length > 0;
  // When several actors can decide together, object reservations can make a
  // sibling mock decision stale before it is submitted. Keep the normal mock
  // varied with talk, location movement, and wait choices in company;
  // interactions remain available whenever no one is present to talk to.
  const pool = !hasCompany
    ? choices
    : talkChoices.length > 0 && (seed % 3 !== 0 || nonReservingChoices.length === 0)
      ? talkChoices
      : nonReservingChoices.length > 0
        ? nonReservingChoices
        : choices;
  const choice = pool[seed % pool.length];
  if (choice === undefined) throw new Error("決策情境沒有可執行的動作。");
  return choice;
}

function normalOutput(context: DecisionContext, repair?: RepairInstruction): ModelOutput {
  const { action, option } = chooseAction(context, repair);
  const output = baseOutput();
  const knownFact = context.known_facts[digestNumber(context.context_digest) % Math.max(1, context.known_facts.length)];
  const other = context.relationships_view[0];
  const phrases: Record<string, string[]> = {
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
    const itemModes: readonly string[] = option.item_modes ?? [];
    const itemMode: ModelOutput["item_mode"] = itemModes.includes("give")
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

export class MockProvider implements ProposalProvider {
  readonly id = "mock";
  mode: MockMode;
  requestCount = 0;

  constructor(mode: MockMode = "normal") {
    this.mode = mode;
  }

  async request(context: DecisionContext, repair?: RepairInstruction): Promise<ProviderResult> {
    this.requestCount += 1;
    if (this.mode === "refusal") return { kind: "refusal", latencyMs: 0 };
    if (this.mode === "timeout") return { kind: "timeout", latencyMs: 20_000 };
    if (this.mode === "auth") {
      return {
        kind: "provider_error",
        category: "auth",
        status: 401,
        retryAfterMs: null,
        providerRequestId: null,
        latencyMs: 0,
      };
    }
    if (this.mode === "quota") {
      return {
        kind: "provider_error",
        category: "quota",
        status: 402,
        retryAfterMs: null,
        providerRequestId: null,
        latencyMs: 0,
      };
    }
    if (this.mode === "rate_limited") {
      return {
        kind: "provider_error",
        category: "rate_limited",
        status: 429,
        retryAfterMs: 5_000,
        providerRequestId: null,
        latencyMs: 0,
      };
    }
    if (this.mode === "chaotic" && repair === undefined) {
      return {
        kind: "success",
        latencyMs: 1,
        output: {
          ...baseOutput(),
          action_type: "use_item",
          target_id: "chr_wenwen",
          item_id: "itm_pudding",
          item_mode: "give",
          wait_minutes: 0,
          intent: "把不存在於手上的布丁送出去",
          appraisal: { target_id: "chr_xiaoqing", feeling: "more_trust" },
        },
      };
    }
    return { kind: "success", output: normalOutput(context, repair), latencyMs: 1 };
  }
}
