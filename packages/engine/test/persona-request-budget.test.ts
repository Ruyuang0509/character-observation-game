import { describe, expect, it } from "vitest";
import type { ActionProposal, DecisionContext, ModelOutput, PendingDecision } from "@cog/contracts";

import {
  SeededRng,
  advance,
  apply,
  applyFallback,
  createBuiltInSample,
  isDramaticPendingDecision,
  issueDecision,
  readyPendingDecisions,
  type EngineState,
  type RulesetVersion,
} from "../src/index.js";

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

interface RequestBudgetResult {
  readonly total: number;
  readonly directFeatureRequests: number;
  readonly byReason: Readonly<Record<string, number>>;
  readonly byCause: Readonly<Record<string, number>>;
  readonly byRoot: Readonly<Record<string, number>>;
  readonly byActorReason: Readonly<Record<string, number>>;
}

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

async function measure(rulesetVersion: RulesetVersion): Promise<RequestBudgetResult> {
  const mockProviderSpecifier: string = "../../../apps/web/src/mock-provider.ts";
  const { MockProvider } = await import(mockProviderSpecifier) as {
    MockProvider: new (mode: "normal") => MockProvider;
  };
  const provider = new MockProvider("normal");
  let state = createBuiltInSample("5f2c9a7e13b40d68", rulesetVersion, { startTick: 1_080 });
  let sequence = 0;
  let total = 0;
  let directFeatureRequests = 0;
  const byReason: Record<string, number> = {};
  const byCause: Record<string, number> = {};
  const byRoot: Record<string, number> = {};
  const byActorReason: Record<string, number> = {};

  const request = async (
    context: DecisionContext,
    trigger: PendingDecision,
    repair?: { readonly kind: "rules"; readonly details: readonly string[] },
  ): Promise<ModelOutput> => {
    total += 1;
    byReason[trigger.reason] = (byReason[trigger.reason] ?? 0) + 1;
    const source = trigger.source_event_id === null
      ? undefined
      : state.events.find((event) => event.event_id === trigger.source_event_id);
    if (source === undefined) directFeatureRequests += 1;
    const sourceLabel = source === undefined
      ? "direct"
      : String(source.payload["template_id"] ?? source.payload["kind"] ?? source.type);
    const cause = trigger.reason + ":" + sourceLabel;
    byCause[cause] = (byCause[cause] ?? 0) + 1;
    const actorReason = trigger.actor_id + ":" + trigger.reason;
    byActorReason[actorReason] = (byActorReason[actorReason] ?? 0) + 1;
    const ancestors: typeof state.events[number][] = [];
    const remaining = source === undefined ? [] : [source];
    const seen = new Set<string>();
    while (remaining.length > 0) {
      const candidate = remaining.pop();
      if (candidate === undefined || seen.has(candidate.event_id)) continue;
      seen.add(candidate.event_id);
      ancestors.push(candidate);
      for (const causeId of candidate.cause_event_ids) {
        const parent = state.events.find((event) => event.event_id === causeId);
        if (parent !== undefined) remaining.push(parent);
      }
    }
    const rootEvent = ancestors
      .filter((event) => event.type === "environment_event" && event.source === "director")
      .sort((left, right) => left.seq - right.seq)[0] ??
      ancestors.sort((left, right) => left.seq - right.seq)[0];
    const rootLabel = rootEvent === undefined
      ? "direct"
      : String(rootEvent.payload["template_id"] ?? rootEvent.payload["kind"] ?? rootEvent.type) +
        "@" + rootEvent.event_id;
    const root = trigger.reason + ":" + rootLabel;
    byRoot[root] = (byRoot[root] ?? 0) + 1;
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
      const issued = issueDecision(state, {
        actorId: trigger.actor_id,
        decisionId,
        turnId: sequence,
        leaseExpiresAt: "2030-01-01T00:00:00.000Z",
        trigger,
        maxModelCalls: 3,
      });
      state = issued.newState;
      let output = await request(issued.context, trigger);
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
          output = await request(issued.context, trigger, {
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

  while (state.world.sim_tick < 1_680) {
    await resolveReady();
    state = advance(state, 1, new SeededRng(state.world.rng_state)).newState;
  }
  await resolveReady();
  return { total, directFeatureRequests, byReason, byCause, byRoot, byActorReason };
}

describe("persona full-scheduler request budget", () => {
  it("adds no direct feature requests and never exceeds rs_m6.3 for the same seed", async () => {
    const legacy = await measure("rs_m6.3");
    const persona = await measure("rs_m7.1");
    const evidence = JSON.stringify({ legacy, persona }, null, 2);
    expect(legacy.directFeatureRequests, evidence).toBe(0);
    expect(persona.directFeatureRequests, evidence).toBe(0);
    expect(persona.byCause["perceived_event:env_package_arrives"], evidence).toBe(
      legacy.byCause["perceived_event:env_package_arrives"],
    );
    expect(persona.total, evidence).toBeLessThanOrEqual(legacy.total);
  }, 60_000);
});
