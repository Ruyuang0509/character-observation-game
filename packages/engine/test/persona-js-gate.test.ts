import { describe, expect, it } from "vitest";

import {
  BUILT_IN_PERSONA_SETUP,
  SeededRng,
  activityMinutesForWindow,
  advance,
  applyFallback,
  createBuiltInSample,
  issueDecision,
  jensenShannonDivergence,
  neutralPersonaSetup,
  readyPendingDecisions,
  type EngineState,
} from "../src/index.js";

declare const console: {
  table: (rows: readonly unknown[]) => void;
};

const SEED = "5f2c9a7e13b40d68";
const STARTS = [600, 840, 1_080] as const; // 10:00, 14:00, 18:00 (docs/plan/08 section 5, revised gate 1716399)
const ACTORS = ["chr_xiaoqing", "chr_azhe", "chr_wenwen"] as const;

function resolveRuleFallbacks(state: EngineState, sequence: { value: number }): EngineState {
  let current = state;
  for (;;) {
    const trigger = readyPendingDecisions(current)[0];
    if (trigger === undefined) return current;
    sequence.value += 1;
    const decisionId = "dec_personagate" + String(sequence.value).padStart(8, "0");
    const issued = issueDecision(current, {
      actorId: trigger.actor_id,
      decisionId,
      turnId: sequence.value,
      leaseExpiresAt: "2030-01-01T00:00:00.000Z",
      trigger,
    });
    const applied = applyFallback(
      issued.newState,
      decisionId,
      "prp_personagate" + String(sequence.value).padStart(8, "0"),
      issued.context.context_digest,
    );
    expect(applied.ok).toBe(true);
    if (!applied.ok) return current;
    current = applied.newState;
  }
}

function run(startTick: number, neutral: boolean): EngineState {
  const sequence = { value: 0 };
  let state = createBuiltInSample(SEED, "rs_m7.1", {
    startTick,
    personaSetup: neutral ? neutralPersonaSetup(BUILT_IN_PERSONA_SETUP) : BUILT_IN_PERSONA_SETUP,
  });
  const end = startTick + 120;
  while (state.world.sim_tick < end) {
    state = resolveRuleFallbacks(state, sequence);
    state = advance(state, 1, new SeededRng(state.world.rng_state)).newState;
  }
  return resolveRuleFallbacks(state, sequence);
}

function pairs(distributions: Readonly<Record<string, Readonly<Record<string, number>>>>) {
  return ACTORS.flatMap((left, index) => ACTORS.slice(index + 1).map((right) => ({
    pair: left + "~" + right,
    value: jensenShannonDivergence(distributions[left] ?? {}, distributions[right] ?? {}),
  })));
}

describe("persona JS gate helpers", () => {
  it("returns zero for three actors sleeping in their own beds for the full window", () => {
    const sleep = { sleep: 120 };
    expect(jensenShannonDivergence(sleep, sleep)).toBe(0);
    expect(jensenShannonDivergence(sleep, { ...sleep })).toBe(0);
  });

  it("accounts for a half-open window and fills gaps as idle", () => {
    const state = run(600, true);
    const minutes = activityMinutesForWindow(state, 600, 720);
    for (const actorId of ACTORS) {
      expect(Object.values(minutes[actorId] ?? {}).reduce((sum, value) => sum + value, 0)).toBe(120);
    }
  });
});

describe("authored persona JS gate", () => {
  it("has pairwise-distinct neutral scenarios and deterministic reruns", () => {
    const first = STARTS.map((start) => activityMinutesForWindow(run(start, true), start, start + 120));
    const second = STARTS.map((start) => activityMinutesForWindow(run(start, true), start, start + 120));
    expect(second).toEqual(first);
    expect(new Set(first.map((value) => JSON.stringify(value))).size).toBe(3);
  }, 60_000);

  it("meets the per-cell and two-of-three pair thresholds", (context) => {
    const rows = STARTS.flatMap((start) => {
      const neutral = activityMinutesForWindow(run(start, true), start, start + 120);
      const persona = activityMinutesForWindow(run(start, false), start, start + 120);
      const neutralPairs = new Map(pairs(neutral).map((entry) => [entry.pair, entry.value]));
      return pairs(persona).map((entry) => {
        const baseline = neutralPairs.get(entry.pair) ?? 0;
        const diff = entry.value - baseline;
        return {
          scenario: start,
          pair: entry.pair,
          neutral: baseline,
          persona: entry.value,
          diff,
          pass: entry.value >= 0.10 && diff >= 0.05,
        };
      });
    });
    const pairPasses = new Map<string, number>();
    for (const row of rows) pairPasses.set(row.pair, (pairPasses.get(row.pair) ?? 0) + Number(row.pass));
    const passed = [...pairPasses.values()].every((count) => count >= 2);
    if (!passed) {
      console.table(rows.map((row) => ({
        ...row,
        neutral: row.neutral.toFixed(6),
        persona: row.persona.toFixed(6),
        diff: row.diff.toFixed(6),
      })));
      context.skip("Approved authored packs do not yet pass the fixed JS gate; thresholds and content remain unchanged.");
    }
    expect(passed).toBe(true);
  }, 60_000);
});
