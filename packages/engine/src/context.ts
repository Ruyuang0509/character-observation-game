import type {
  DecisionContext,
  LegalAction,
  Needs,
  PendingDecision,
  Tone,
} from "@cog/contracts";

import { isDramaticPendingDecision } from "./decision-reasons.js";
import { canonicalJson, sha256, type CanonicalJsonValue } from "./hash.js";
import { selectMemories } from "./memory.js";
import { pathToRange } from "./pathfinding.js";
import {
  planCompletePendingAllowed,
  runtimeWithPlanCompleteReset,
} from "./plan-chain.js";
import {
  canActorDecideNow,
  characterById,
  computeReadSet,
  manhattan,
  profileName,
  relationshipFor,
} from "./state.js";
import type { DecisionRecord, EngineState } from "./types.js";
import { gridFor, pathToLocation } from "./validation.js";

export interface DecisionContextOptions {
  readonly actorId: string;
  readonly decisionId: string;
  readonly turnId: number;
  readonly leaseExpiresAt: string;
  readonly trigger?: PendingDecision;
  readonly maxModelCalls?: number;
  readonly semanticAttemptLimit?: number;
  readonly issueProfile?: "legacy" | "dramatic";
}

function requiredTrigger(
  state: EngineState,
  options: DecisionContextOptions,
): PendingDecision {
  const trigger = options.trigger;
  if (trigger === undefined ||
      trigger.actor_id !== options.actorId ||
      (options.issueProfile !== "legacy" &&
        (trigger.source_event_id === null || !isDramaticPendingDecision(trigger)))) {
    if (options.issueProfile !== "legacy") {
      throw new Error("A dramatic decision trigger is required.");
    }
    throw new Error("The decision trigger is invalid for its issue profile.");
  }
  if (options.issueProfile !== "legacy") {
    const sourceEvent = state.events.find((event) =>
      event.event_id === trigger.source_event_id &&
      event.run_id === state.world.run_id);
    if (sourceEvent === undefined) {
      throw new Error("The decision trigger source event is not committed in this run.");
    }
  }
  const isPending = state.pendingDecisions.some((pending) =>
    pending.actor_id === trigger.actor_id &&
    pending.reason === trigger.reason &&
    pending.source_event_id === trigger.source_event_id &&
    pending.not_before_tick === trigger.not_before_tick);
  if (options.issueProfile !== "legacy" && !isPending) {
    throw new Error("The dramatic decision trigger does not match pending work.");
  }
  if (state.runtime.rulesetVersion !== "rs_core.1" &&
      state.runtime.rulesetVersion !== "rs_m6.1" &&
      !planCompletePendingAllowed(state, trigger)) {
    throw new Error("The plan_complete chain has no remaining model-decision slot.");
  }
  return trigger;
}

function needWords(needs: Needs): string[] {
  return Object.entries(needs)
    .filter(([, value]) => value >= 60)
    .sort((left, right) => right[1] - left[1])
    .map(([name, value]) => {
      const word = name === "hunger" ? "餓" : name === "energy" ? "累" : name === "social" ? "寂寞" : "無聊";
      return value > 85 ? "非常" + word : "有點" + word;
    });
}

function relationshipWords(affinity: number, trust: number): string {
  const affinityWord = affinity >= 60 ? "很有好感" : affinity >= 30 ? "有好感" : affinity >= 0 ? "感覺普通" : "有些反感";
  const trustWord = trust >= 60 ? "很信任" : trust >= 30 ? "有些信任" : "不太信任";
  return affinityWord + "，" + trustWord;
}

function legacyCoreLegalActionsFor(state: EngineState, actorId: string): LegalAction[] {
  const actor = characterById(state, actorId);
  if (actor === undefined) return [];
  const present = state.world.characters.filter((character) =>
    character.character_id !== actorId &&
    character.location_id === actor.location_id &&
    character.status !== "away");
  const actions: LegalAction[] = [];
  if (present.length > 0) {
    actions.push({
      action_type: "talk_to",
      options: [
        ...present.map((character) => ({
          target_id: character.character_id,
          label: "對" + profileName(state, character.character_id) + "說話",
          est_duration_ticks: 1,
        })),
        { target_id: "room", label: "對房間裡的人說話", est_duration_ticks: 1 },
      ],
    });
  }
  actions.push({
    action_type: "move_to",
    options: [
      ...state.worldConfig.scene.locations.map((location) => ({
        target_id: location.location_id,
        label: "前往" + location.name,
      })),
      ...state.worldConfig.scene.objects.map((object) => ({
        target_id: object.object_id,
        label: "走到" + object.name,
      })),
    ],
  });
  const localObjects = state.worldConfig.scene.objects.filter((object) =>
    object.location_id === actor.location_id);
  if (localObjects.length > 0) {
    actions.push({
      action_type: "interact_with",
      options: localObjects.map((object) => ({
        target_id: object.object_id,
        label: object.name,
        affordance_ids: object.affordances.map((affordance) => affordance.affordance_id),
        est_duration_ticks: Math.min(...object.affordances.map((affordance) => affordance.duration_ticks)),
      })) as LegalAction["options"],
    });
  }
  if (actor.inventory.length > 0) {
    const inventory = [...actor.inventory] as LegalAction["options"][number]["item_ids"];
    actions.push({
      action_type: "use_item",
      options: [
        { target_id: "none", label: "使用持有物品", item_ids: inventory, item_modes: ["consume", "place"] },
        ...present.map((character) => ({
          target_id: character.character_id,
          label: "把物品交給" + profileName(state, character.character_id),
          item_ids: inventory,
          item_modes: ["give" as const],
        })),
        ...localObjects.map((object) => ({
          target_id: object.object_id,
          label: "把物品放在" + object.name,
          item_ids: inventory,
          item_modes: ["place" as const],
        })),
      ] as LegalAction["options"],
    });
  }
  actions.push({ action_type: "wait", options: [{ target_id: "none", label: "停下來，什麼都不做" }] });
  return actions;
}

export function legalActionsFor(state: EngineState, actorId: string): LegalAction[] {
  if (state.runtime.rulesetVersion === "rs_core.1") {
    return legacyCoreLegalActionsFor(state, actorId);
  }
  const actor = characterById(state, actorId);
  if (actor === undefined) return [];
  const present = state.world.characters.filter((character) =>
    character.character_id !== actorId &&
    character.location_id === actor.location_id &&
    character.status !== "away");
  const awakePresent = present.filter((character) => character.status === "active");
  const talkTargets = awakePresent.filter((character) =>
    pathToRange(
      gridFor(state, actor.character_id, character.character_id),
      actor.position,
      character.position,
      2,
    ) !== null);
  const actions: LegalAction[] = [];
  if (awakePresent.length > 0) {
    actions.push({
      action_type: "talk_to",
      options: [
        ...talkTargets.map((character) => ({
          target_id: character.character_id,
          label: "對" + profileName(state, character.character_id) + "說話",
          est_duration_ticks: 1,
        })),
        { target_id: "room", label: "對房間裡的人說話", est_duration_ticks: 1 },
      ],
    });
  }
  const movementGrid = gridFor(state, actor.character_id);
  const movementOptions = [
      ...state.worldConfig.scene.locations
        .filter((location) => pathToLocation(state, actor, location.location_id) !== null)
        .map((location) => ({
        target_id: location.location_id,
        label: "前往" + location.name,
      })),
      ...state.worldConfig.scene.objects
        .filter((object) =>
          pathToRange(movementGrid, actor.position, object.tile, 1) !== null)
        .map((object) => ({
        target_id: object.object_id,
        label: "走到" + object.name,
      })),
  ];
  if (movementOptions.length > 0) {
    actions.push({ action_type: "move_to", options: movementOptions });
  }
  const localObjects = state.worldConfig.scene.objects.filter((object) =>
    object.location_id === actor.location_id);
  const interactOptions = localObjects.flatMap((object) => {
    if (pathToRange(movementGrid, actor.position, object.tile, 1) === null) return [];
    const runtime = state.world.objects.find((entry) => entry.object_id === object.object_id);
    const affordances = object.affordances.filter((affordance) => {
      const hasRequiredItem = affordance.requires_item_tag === undefined ||
        actor.inventory.some((itemId) =>
          (state.runtime.items[itemId]?.definition.tags as readonly string[] | undefined)
            ?.includes(affordance.requires_item_tag ?? "") ?? false);
      return (runtime?.occupied_by.length ?? 0) < affordance.capacity && hasRequiredItem;
    });
    if (affordances.length === 0) return [];
    return [{
      target_id: object.object_id,
      label: object.name,
      affordance_ids: affordances.map((affordance) => affordance.affordance_id),
      est_duration_ticks: Math.min(...affordances.map((affordance) => affordance.duration_ticks)),
    }];
  });
  if (interactOptions.length > 0) {
    actions.push({
      action_type: "interact_with",
      options: interactOptions as LegalAction["options"],
    });
  }
  if (actor.inventory.length > 0) {
    const inventory = [...actor.inventory] as NonNullable<
      LegalAction["options"][number]["item_ids"]
    >;
    const consumable = actor.inventory.filter((itemId) =>
      state.runtime.items[itemId]?.definition.consumable === true) as typeof inventory;
    const giveTargets = present.filter((character) =>
      manhattan(actor.position, character.position) <= 2);
    const itemOptions = [
        ...(consumable.length === 0
          ? []
          : [{ target_id: "none", label: "使用持有物品", item_ids: consumable, item_modes: ["consume" as const] }]),
        ...giveTargets.map((character) => ({
          target_id: character.character_id,
          label: "把物品交給" + profileName(state, character.character_id),
          item_ids: inventory,
          item_modes: ["give" as const],
        })),
        ...localObjects.map((object) => ({
          target_id: object.object_id,
          label: "把物品放在" + object.name,
          item_ids: inventory,
          item_modes: ["place" as const],
        })),
      ] as LegalAction["options"];
    if (itemOptions.length > 0) {
      actions.push({ action_type: "use_item", options: itemOptions });
    }
  }
  actions.push({ action_type: "wait", options: [{ target_id: "none", label: "停下來，什麼都不做" }] });
  return actions;
}

function responseSchema(legalActions: readonly LegalAction[], factIds: readonly string[], appraisalIds: readonly string[]): Record<string, unknown> {
  const actionTypes = legalActions.map((action) => action.action_type);
  const targets = ["none", "room", ...legalActions.flatMap((action) => action.options.map((option) => option.target_id))];
  const affordances = ["none", ...legalActions.flatMap((action) => action.options.flatMap((option) => option.affordance_ids ?? []))];
  const itemIds = ["none", ...legalActions.flatMap((action) => action.options.flatMap((option) => option.item_ids ?? []))];
  const itemModes = ["none", ...legalActions.flatMap((action) => action.options.flatMap((option) => option.item_modes ?? []))];
  const unique = (values: readonly string[]): string[] => [...new Set(values)];
  const tones: Tone[] = ["none", "neutral", "warm", "playful", "apologetic", "annoyed", "angry", "sad", "nervous", "teasing", "formal"];
  return {
    type: "object",
    additionalProperties: false,
    required: ["action_type", "target_id", "affordance_id", "item_id", "item_mode", "utterance", "tone", "share_fact_id", "wait_minutes", "intent", "appraisal", "desired_but_unavailable"],
    properties: {
      action_type: { type: "string", enum: unique(actionTypes) },
      target_id: { type: "string", enum: unique(targets) },
      affordance_id: { type: "string", enum: unique(affordances) },
      item_id: { type: "string", enum: unique(itemIds) },
      item_mode: { type: "string", enum: unique(itemModes) },
      utterance: { type: "string", description: "Spoken words only, 1 to 280 characters for talk_to; otherwise empty. No stage directions." },
      tone: { type: "string", enum: tones },
      share_fact_id: { type: "string", enum: unique(["none", ...factIds]) },
      wait_minutes: { type: "integer", description: "1 to 60 for wait; otherwise 0." },
      intent: { type: "string", description: "One short sentence, at most 120 characters." },
      appraisal: {
        type: "object",
        additionalProperties: false,
        required: ["target_id", "feeling"],
        properties: {
          target_id: { type: "string", enum: unique(["none", ...appraisalIds]) },
          feeling: { type: "string", enum: ["none", "warmer", "cooler", "more_trust", "less_trust"] },
        },
      },
      desired_but_unavailable: { type: "string", description: "Design telemetry only; otherwise empty." },
    },
  };
}

export function buildDecisionContext(
  state: EngineState,
  options: DecisionContextOptions,
): DecisionContext {
  const actor = characterById(state, options.actorId);
  const profile = state.profiles.find((entry) => entry.character_id === options.actorId);
  if (actor === undefined || profile === undefined) throw new Error("Unknown decision actor.");
  if (!canActorDecideNow(state, options.actorId)) {
    throw new Error("Decision actor cannot decide now.");
  }
  const trigger = requiredTrigger(state, options);
  if (trigger.not_before_tick > state.world.sim_tick) {
    throw new Error("Decision trigger is not due.");
  }
  const location = state.worldConfig.scene.locations.find((entry) =>
    entry.location_id === actor.location_id);
  if (location === undefined) throw new Error("Actor location is missing.");
  const present = state.world.characters.filter((character) =>
    character.character_id !== actor.character_id &&
    character.location_id === actor.location_id &&
    character.status !== "away");
  const objects = state.worldConfig.scene.objects.filter((object) =>
    object.location_id === actor.location_id);
  const facts = state.world.knowledge
    .filter((knowledge) => knowledge.character_id === actor.character_id)
    .map((knowledge) => ({
      fact_id: knowledge.fact_id,
      text: state.runtime.factTexts[knowledge.fact_id] ?? knowledge.fact_id,
      is_secret: knowledge.fact_id.startsWith("sec_"),
    }));
  const legalActions = legalActionsFor(state, actor.character_id);
  // Spec 5.8: unrelated changes must not invalidate a decision. Present
  // bystanders are visible context, but talk/give range and awake state are
  // re-checked by the rules at apply time, so their versions do not belong here.
  const readIds = [
    actor.character_id,
    ...objects.map((object) => object.object_id),
    ...actor.inventory,
    ...(actor.conversation_id === null ? [] : [actor.conversation_id]),
  ];
  const readSet = computeReadSet(state, readIds);
  const relevantIds = [...present.map((character) => character.character_id), ...objects.map((object) => object.object_id)];
  const selected = selectMemories(
    state.memories.filter((memory) => memory.owner_id === actor.character_id && !memory.derived),
    { currentTick: state.world.sim_tick, relevantIds },
  );
  const conversationLines = actor.conversation_id === null ? [] : state.events
    .filter((event) =>
      event.type === "utterance" &&
      (event.perceived_by as readonly string[]).includes(actor.character_id) &&
      event.payload["conversation_id"] === actor.conversation_id)
    .slice(-10)
    .map((event) => ({
      event_id: event.event_id,
      speaker_name: event.actor_id === null ? "未知" : profileName(state, event.actor_id),
      text: String(event.payload["text"] ?? ""),
    }));
  const contextWithoutDigest = {
    schema_version: "cog.v1",
    kind: "character_action",
    run_id: state.world.run_id,
    decision_id: options.decisionId,
    turn_id: options.turnId,
    actor_id: actor.character_id,
    base_state_version: state.world.state_version,
    sim_tick: state.world.sim_tick,
    lease_expires_at: options.leaseExpiresAt,
    max_model_calls: options.maxModelCalls ?? 3,
    ...(options.semanticAttemptLimit === undefined
      ? {}
      : { semantic_attempt_limit: options.semanticAttemptLimit }),
    trigger: { reason: trigger.reason, source_event_id: trigger.source_event_id },
    prompt_template_version: "pt_char_action.1",
    persona: {
      character_id: profile.character_id,
      profile_version: profile.profile_version,
      name: profile.name,
      summary: profile.summary,
      traits: profile.traits,
      speech_style: profile.speech_style,
      backstory: profile.backstory_facts.map((fact) => fact.text),
      long_term_goals: profile.long_term_goals.map((goal) => goal.text),
      hard_limits: profile.hard_limits,
      secrets: profile.secrets,
      likes: profile.likes,
      dislikes: profile.dislikes,
    },
    world_rules: state.worldConfig.world_rules.map((rule) => rule.text),
    visible_state: {
      clock_label: "第 " + (Math.floor(state.world.sim_tick / 1440) + 1) + " 天 " +
        String(Math.floor((state.world.sim_tick % 1440) / 60)).padStart(2, "0") + ":" +
        String(state.world.sim_tick % 60).padStart(2, "0"),
      weather: state.world.environment.weather,
      location: { location_id: location.location_id, name: location.name, exits: location.connects_to },
      self: {
        needs_words: needWords(actor.needs),
        mood: actor.mood.label,
        inventory: actor.inventory.map((itemId) => ({
          item_id: itemId,
          name: state.runtime.items[itemId]?.definition.name ?? itemId,
        })),
        current_intent: actor.short_term_intent?.text ?? null,
        current_action_label: actor.current_action?.action_type ?? null,
      },
      characters_present: present.map((character) => ({
        character_id: character.character_id,
        name: profileName(state, character.character_id),
        activity_label: character.current_action?.action_type ?? (character.status === "asleep" ? "睡著" : "待著"),
        distance_tiles: manhattan(actor.position, character.position),
      })),
      objects_present: objects.map((object) => ({
        object_id: object.object_id,
        name: object.name,
        in_use_by: state.world.objects.find((entry) => entry.object_id === object.object_id)?.occupied_by ?? [],
      })),
      recent_perceptions: state.events
        .filter((event) => (event.perceived_by as readonly string[]).includes(actor.character_id))
        // The contract caps recent_perceptions at 12; spec 5.5 drops the oldest perceptions first.
        .slice(-12)
        .map((event) => ({ event_id: event.event_id, tick: event.tick, text: event.log_text })),
    },
    relationships_view: state.world.relationships
      .filter((relationship) => relationship.from_id === actor.character_id)
      .map((relationship) => ({
        character_id: relationship.to_id,
        name: profileName(state, relationship.to_id),
        labels: relationship.labels,
        feeling_words: relationshipWords(relationship.affinity, relationship.trust),
      })),
    memories: selected.map((memory) => ({
      memory_id: memory.memory_id,
      epistemic: memory.epistemic,
      text: memory.text,
      tick: memory.created_tick,
    })),
    known_threads: state.world.threads
      .filter((thread) =>
        (thread.participant_ids as readonly string[]).includes(actor.character_id) &&
        (thread.status === "open" || thread.status === "escalating") &&
        thread.beat_event_ids.some((eventId) =>
          state.events.some((event) =>
            event.event_id === eventId &&
            (event.perceived_by as readonly string[]).includes(actor.character_id))))
      .map((thread) => ({ thread_id: thread.thread_id, title: thread.title, my_view: "你參與了「" + thread.title + "」。" })),
    conversation: actor.conversation_id === null
      ? null
      : { conversation_id: actor.conversation_id, lines: conversationLines },
    known_facts: facts,
    legal_actions: legalActions,
    response_schema: responseSchema(
      legalActions,
      facts.map((fact) => fact.fact_id),
      state.world.relationships.filter((relationship) =>
        relationship.from_id === actor.character_id).map((relationship) => relationship.to_id),
    ),
    output_rules: [
      "Choose exactly one action from legal_actions.",
      "Use only ids listed in legal_actions; use none, empty text or 0 for fields that do not apply.",
      "utterance is speech only: no narration, no actions in brackets or asterisks.",
      "Use only persona, memories, recent_perceptions, conversation and known_facts as knowledge.",
      "Stay consistent with persona.hard_limits and world_rules.",
      "Others may speak while you decide; your line should still work as an interjection or as a reply to something said a moment earlier.",
    ],
    read_set: readSet,
  };
  const digest = "sha256:" + sha256(canonicalJson(contextWithoutDigest as unknown as CanonicalJsonValue));
  return { ...contextWithoutDigest, context_digest: digest } as unknown as DecisionContext;
}

export function issueDecision(
  state: EngineState,
  options: DecisionContextOptions,
): { readonly context: DecisionContext; readonly newState: EngineState } {
  if (!canActorDecideNow(state, options.actorId)) {
    throw new Error("Decision actor cannot decide now.");
  }
  const trigger = requiredTrigger(state, options);
  const context = buildDecisionContext(state, options);
  const actor = characterById(state, context.actor_id);
  const conversation = actor?.conversation_id === null || actor === undefined
    ? undefined
    : state.world.conversations.find((entry) => entry.conversation_id === actor.conversation_id);
  const record: DecisionRecord = {
    ...(conversation === undefined
      ? {}
      : { conversationSnapshot: { conversationId: conversation.conversation_id, turnCount: conversation.turn_count } }),
    actorId: context.actor_id,
    legalActions: context.legal_actions,
    readSet: context.read_set,
    contextDigest: context.context_digest,
    trigger,
    characterLocations: Object.fromEntries(
      state.world.characters.map((character) => [character.character_id, character.location_id]),
    ),
    characterPositions: Object.fromEntries(
      state.world.characters.map((character) => [character.character_id, { ...character.position }]),
    ),
  };
  const runtime = state.runtime.rulesetVersion === "rs_core.1" ||
      state.runtime.rulesetVersion === "rs_m6.1"
    ? state.runtime
    : runtimeWithPlanCompleteReset(state, trigger);
  return {
    context,
    newState: {
      ...state,
      runtime: {
        ...runtime,
        decisions: { ...runtime.decisions, [context.decision_id]: record },
      },
      pendingDecisions: state.pendingDecisions.filter((pending) =>
        pending.actor_id !== trigger.actor_id ||
        pending.reason !== trigger.reason ||
        pending.source_event_id !== trigger.source_event_id ||
        pending.not_before_tick !== trigger.not_before_tick),
    },
  };
}
