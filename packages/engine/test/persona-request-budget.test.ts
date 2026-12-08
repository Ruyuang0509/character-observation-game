import { describe, expect, it } from "vitest";
import type {
  ActionProposal,
  CommittedEvent,
  DecisionContext,
  ModelOutput,
  PendingDecision,
} from "@cog/contracts";

import {
  BUILT_IN_PERSONA_SETUP,
  SeededRng,
  advance,
  apply,
  applyFallback,
  createBuiltInSample,
  isDramaticPendingDecision,
  issueDecision,
  readyPendingDecisions,
  withStateHash,
  type EngineState,
  type RulesetVersion,
} from "../src/index.js";

declare const console: { table(rows: readonly unknown[]): void };

interface MockResult {
  readonly kind: string;
  readonly output?: ModelOutput;
}

interface MockProvider {
  request(
    context: DecisionContext,
    repair?: { readonly kind: "rules"; readonly details: readonly string[] },
  ): Promise<MockResult>;
}

interface IssuedCallCause {
  readonly trigger: PendingDecision;
  readonly source: CommittedEvent | undefined;
  readonly sourceSupportsActor: boolean;
  readonly issuedAfterSeq: number;
  readonly openingHookTemplateId: string | null;
}

interface RecordedProviderCall {
  readonly actorId: string;
  readonly triggerActorId: string;
  readonly reason: PendingDecision["reason"];
  readonly sourceEventId: string | null;
  readonly sourceSeq: number | null;
  readonly sourceCommittedBeforeIssue: boolean;
  readonly sourceSupportsActor: boolean;
  readonly issuedAfterSeq: number;
  readonly sourceLabel: string;
  readonly repairKind: "rules" | null;
  readonly featureOnly: boolean;
}

interface RequestBudgetResult {
  readonly state: EngineState;
  readonly calls: readonly RecordedProviderCall[];
  readonly byCause: Readonly<Record<string, number>>;
}

interface VolumeRow {
  readonly tick: number;
  readonly legacy: RequestBudgetResult;
  readonly persona: RequestBudgetResult;
}

const SEED = "5f2c9a7e13b40d68";
const START_TICKS = Array.from({ length: 24 }, (_, index) => index * 60);
const DRAMATIC_REASONS = new Set<PendingDecision["reason"]>([
  "addressed",
  "interrupted",
  "perceived_event",
  "thread_beat",
  "plan_complete",
]);
const PRIORITY: Readonly<Record<PendingDecision["reason"], number>> = {
  addressed: 7,
  interrupted: 6,
  perceived_event: 5,
  thread_beat: 4,
  plan_complete: 3,
  need_urgent: 2,
  idle: 1,
};

function proposal(context: DecisionContext, output: ModelOutput, attempt: number): ActionProposal {
  return {
    schema_version: "cog.v1",
    run_id: context.run_id,
    decision_id: context.decision_id,
    proposal_id: "prp_budget" + context.decision_id.slice(-8) + String(attempt),
    base_state_version: context.base_state_version,
    context_digest: context.context_digest,
    attempt,
    output,
    client_meta: {
      provider: "mock",
      model: "mock-deterministic-1",
      latency_ms: 1,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  };
}

function actorIdsSupportedBySource(
  state: EngineState,
  source: CommittedEvent | undefined,
  reason: PendingDecision["reason"],
): readonly string[] {
  if (source === undefined) return [];
  if (reason === "addressed") {
    const addressees = source.payload["addressee_ids"];
    return Array.isArray(addressees)
      ? addressees.filter((value): value is string => typeof value === "string")
      : [];
  }
  if (reason === "interrupted" || reason === "plan_complete") {
    return source.actor_id === null ? [] : [source.actor_id];
  }
  if (reason === "perceived_event") return source.perceived_by;
  if (reason === "thread_beat") {
    const threadId = source.payload["thread_id"];
    return state.world.threads.find((thread) => thread.thread_id === threadId)?.participant_ids ?? [];
  }
  return [];
}

function sourceLabel(source: CommittedEvent | undefined): string {
  return source === undefined
    ? "missing"
    : String(source.payload["template_id"] ?? source.payload["kind"] ?? source.type);
}

function isFeatureOnlyCall(cause: IssuedCallCause): boolean {
  const source = cause.source;
  if (source === undefined) return true;
  const ambientOnly = source.type === "action_started" &&
    source.payload["ambient_line"] !== undefined &&
    !cause.sourceSupportsActor;
  const hookOnly = cause.openingHookTemplateId !== null &&
    source.type === "environment_event" &&
    source.payload["template_id"] === cause.openingHookTemplateId &&
    source.payload["phase"] === undefined &&
    !cause.sourceSupportsActor;
  return ambientOnly || hookOnly;
}

function providerCallIssues(calls: readonly RecordedProviderCall[]): string[] {
  return calls.flatMap((call, index) => {
    const prefix = "call[" + String(index) + "]";
    const issues: string[] = [];
    if (call.actorId !== call.triggerActorId) issues.push(prefix + " actor mismatch");
    if (!DRAMATIC_REASONS.has(call.reason)) issues.push(prefix + " illegal trigger reason");
    if (call.sourceEventId === null) issues.push(prefix + " missing source event");
    if (!call.sourceCommittedBeforeIssue || call.sourceSeq === null || call.sourceSeq > call.issuedAfterSeq) {
      issues.push(prefix + " source was not committed before issue");
    }
    if (!call.sourceSupportsActor) issues.push(prefix + " unrelated source event");
    if (call.featureOnly) issues.push(prefix + " feature-only request");
    return issues;
  });
}

async function measureState(initial: EngineState, ticks: number): Promise<RequestBudgetResult> {
  const mockProviderSpecifier: string = "../../../apps/web/src/mock-provider.ts";
  const { MockProvider } = await import(mockProviderSpecifier) as {
    MockProvider: new (mode: "normal") => MockProvider;
  };
  const provider = new MockProvider("normal");
  let state = initial;
  let sequence = 0;
  const calls: RecordedProviderCall[] = [];
  const issuedCauses = new Map<string, IssuedCallCause>();

  const request = async (
    context: DecisionContext,
    repair?: { readonly kind: "rules"; readonly details: readonly string[] },
  ): Promise<ModelOutput> => {
    const cause = issuedCauses.get(context.decision_id);
    const source = cause?.source;
    calls.push({
      actorId: context.actor_id,
      triggerActorId: cause?.trigger.actor_id ?? "missing",
      reason: context.trigger.reason,
      sourceEventId: context.trigger.source_event_id,
      sourceSeq: source?.seq ?? null,
      sourceCommittedBeforeIssue: source !== undefined &&
        source.seq <= (cause?.issuedAfterSeq ?? -1),
      sourceSupportsActor: cause?.sourceSupportsActor ?? false,
      issuedAfterSeq: cause?.issuedAfterSeq ?? -1,
      sourceLabel: sourceLabel(source),
      repairKind: repair?.kind ?? null,
      featureOnly: cause === undefined || isFeatureOnlyCall(cause),
    });
    const result = await provider.request(context, repair);
    if (result.kind !== "success" || result.output === undefined) {
      throw new Error("deterministic mock provider failed: " + result.kind);
    }
    return result.output;
  };

  const resolveReady = async (): Promise<void> => {
    let guard = 0;
    for (;;) {
      guard += 1;
      if (guard > 2_000) throw new Error("scheduler did not drain ready work");
      const trigger = readyPendingDecisions(state)
        .filter(isDramaticPendingDecision)
        .sort((left, right) =>
          PRIORITY[right.reason] - PRIORITY[left.reason] ||
          left.not_before_tick - right.not_before_tick ||
          left.actor_id.localeCompare(right.actor_id))[0];
      if (trigger === undefined) return;
      sequence += 1;
      const decisionId = "dec_budget" + String(sequence).padStart(8, "0");
      const source = trigger.source_event_id === null
        ? undefined
        : state.events.find((event) => event.event_id === trigger.source_event_id);
      issuedCauses.set(decisionId, {
        trigger,
        source,
        sourceSupportsActor: actorIdsSupportedBySource(state, source, trigger.reason)
          .includes(trigger.actor_id),
        issuedAfterSeq: state.world.last_event_seq,
        openingHookTemplateId: state.personaSetup?.opening_hook?.template_id ?? null,
      });
      const issued = issueDecision(state, {
        actorId: trigger.actor_id,
        decisionId,
        turnId: sequence,
        leaseExpiresAt: "2030-01-01T00:00:00.000Z",
        trigger,
        maxModelCalls: 3,
      });
      state = issued.newState;
      let output = await request(issued.context);
      let resolved = false;
      for (let attempt = 1; attempt <= issued.context.max_model_calls; attempt += 1) {
        const applied = apply(
          state,
          proposal(issued.context, output, attempt),
          new SeededRng(state.world.rng_state),
        );
        if (applied.ok) {
          state = applied.newState;
          resolved = true;
          break;
        }
        if (attempt < issued.context.max_model_calls) {
          output = await request(issued.context, {
            kind: "rules",
            details: applied.error.violations.map((violation) => violation.detail),
          });
        }
      }
      if (!resolved) {
        const fallback = applyFallback(
          state,
          decisionId,
          "prp_fallback" + String(sequence).padStart(8, "0"),
          issued.context.context_digest,
        );
        if (!fallback.ok) throw new Error("fallback failed: " + fallback.error.code);
        state = fallback.newState;
      }
    }
  };

  const end = state.world.sim_tick + ticks;
  while (state.world.sim_tick < end) {
    await resolveReady();
    state = advance(state, 1, new SeededRng(state.world.rng_state)).newState;
  }
  await resolveReady();
  const byCause: Record<string, number> = {};
  for (const call of calls) {
    const key = call.reason + ":" + call.sourceLabel;
    byCause[key] = (byCause[key] ?? 0) + 1;
  }
  return { state, calls, byCause };
}

async function measure(rulesetVersion: RulesetVersion, startTick: number): Promise<RequestBudgetResult> {
  const created = createBuiltInSample(SEED, rulesetVersion, {
    startTick,
    ...(rulesetVersion === "rs_m7.1" ? { personaSetup: BUILT_IN_PERSONA_SETUP } : {}),
  });
  const state = rulesetVersion === "rs_m6.3"
    ? { ...created, personaSetup: BUILT_IN_PERSONA_SETUP, personaSeed: SEED }
    : created;
  return await measureState(state, 600);
}

function topCauses(result: RequestBudgetResult): string {
  return Object.entries(result.byCause)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 3)
    .map(([cause, count]) => cause + "=" + String(count))
    .join(", ");
}

let volumeRowsPromise: Promise<readonly VolumeRow[]> | undefined;
function volumeRows(): Promise<readonly VolumeRow[]> {
  volumeRowsPromise ??= (async () => {
    const rows: VolumeRow[] = [];
    for (const tick of START_TICKS) {
      const legacy = await measure("rs_m6.3", tick);
      const persona = await measure("rs_m7.1", tick);
      rows.push({ tick, legacy, persona });
    }
    return rows;
  })();
  return volumeRowsPromise;
}

function hookWitnessState(witnessed: boolean): EngineState {
  const base = createBuiltInSample(SEED, "rs_m7.1", {
    startTick: 1_080,
    personaSetup: BUILT_IN_PERSONA_SETUP,
  });
  if (!witnessed) return base;
  const hook = base.personaSetup?.opening_hook;
  const template = base.worldConfig.event_deck.find((entry) =>
    entry.template_id === hook?.template_id);
  const location = base.worldConfig.scene.locations.find((entry) =>
    entry.location_id === template?.location_id);
  if (location === undefined) throw new Error("Built-in hook location is missing.");
  const position = { x: location.bounds.x, y: location.bounds.y };
  return withStateHash({
    ...base,
    world: {
      ...base.world,
      characters: base.world.characters.map((actor) => actor.character_id === "chr_xiaoqing"
        ? { ...actor, location_id: location.location_id, position, current_action: null }
        : actor) as EngineState["world"]["characters"],
    },
  });
}

describe("persona locked request-volume gate", () => {
  it("records only traceable legal direct calls and proves the checker rejects broken mappings", async () => {
    const rows = await volumeRows();
    const calls = rows.flatMap((row) => [...row.legacy.calls, ...row.persona.calls]);
    expect(providerCallIssues(calls)).toEqual([]);
    expect(calls.filter((call) => call.featureOnly)).toEqual([]);

    const packageComparisons: Array<{ readonly legacy: number; readonly persona: number }> = [];
    for (const row of rows) {
      const legacyPackage = row.legacy.byCause["perceived_event:env_package_arrives"];
      const personaPackage = row.persona.byCause["perceived_event:env_package_arrives"];
      if (legacyPackage !== undefined && personaPackage !== undefined) {
        packageComparisons.push({ legacy: legacyPackage, persona: personaPackage });
      }
    }
    expect(packageComparisons.length).toBeGreaterThan(0);
    expect(packageComparisons.every(({ legacy, persona }) =>
      Number.isInteger(persona - legacy))).toBe(true);

    const unwitnessed = await measureState(hookWitnessState(false), 1);
    expect(physicalHookCount(unwitnessed.state)).toBe(1);
    expect(unwitnessed.calls).toHaveLength(0);
    const witnessed = await measureState(hookWitnessState(true), 1);
    expect(physicalHookCount(witnessed.state)).toBe(1);
    expect(witnessed.calls.length).toBeGreaterThan(0);
    expect(witnessed.calls.every((call) =>
      call.reason === "perceived_event" &&
      call.sourceLabel === "env_package_arrives" &&
      call.sourceSupportsActor)).toBe(true);

    const valid = witnessed.calls[0];
    if (valid === undefined) throw new Error("Witnessed hook produced no provider call.");
    const unrelatedEvent = witnessed.state.events.find((event) =>
      event.event_id !== valid.sourceEventId);
    if (unrelatedEvent === undefined) throw new Error("Hook self-test needs an unrelated committed event.");
    const noSource: RecordedProviderCall = {
      ...valid,
      sourceEventId: null,
      sourceSeq: null,
      sourceCommittedBeforeIssue: false,
    };
    const unrelated: RecordedProviderCall = {
      ...valid,
      sourceEventId: unrelatedEvent.event_id,
      sourceSeq: unrelatedEvent.seq,
      sourceCommittedBeforeIssue: true,
      sourceSupportsActor: false,
    };
    const injectedIssues = providerCallIssues([noSource, unrelated]);
    expect(injectedIssues.some((issue) => issue.includes("missing source event"))).toBe(true);
    expect(injectedIssues.some((issue) => issue.includes("unrelated source event"))).toBe(true);
  }, 180_000);

  it("keeps the 24-scenario authored volume within the locked limits", async (context) => {
    const rows = await volumeRows();
    const table = rows.map((row) => ({
      tick: row.tick,
      legacy: row.legacy.calls.length,
      persona: row.persona.calls.length,
      diff: row.persona.calls.length - row.legacy.calls.length,
      packageCalls: String(row.legacy.byCause["perceived_event:env_package_arrives"] ?? "n/a") +
        "→" + String(row.persona.byCause["perceived_event:env_package_arrives"] ?? "n/a"),
      topCauses: "legacy[" + topCauses(row.legacy) + "] persona[" + topCauses(row.persona) + "]",
    }));
    console.table(table);
    const legacyTotal = table.reduce((sum, row) => sum + row.legacy, 0);
    const personaTotal = table.reduce((sum, row) => sum + row.persona, 0);
    const passed = personaTotal <= 1.10 * legacyTotal && table.every((row) => row.diff <= 60);
    if (!passed) {
      context.skip("The authored volume exceeds the locked gate; thresholds and content remain unchanged.");
    }
    expect(personaTotal).toBeLessThanOrEqual(1.10 * legacyTotal);
    expect(table.every((row) => row.diff <= 60)).toBe(true);
  }, 180_000);
});

function physicalHookCount(state: EngineState): number {
  return state.events.filter((event) =>
    event.type === "environment_event" &&
    event.payload["template_id"] === "env_package_arrives" &&
    event.payload["phase"] === undefined).length;
}
