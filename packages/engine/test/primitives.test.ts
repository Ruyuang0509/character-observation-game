import { describe, expect, it } from "vitest";

import {
  EMPTY_EVENT_CHAIN_HASH,
  SeededRng,
  canonicalJson,
  cloneState,
  findPath,
  nextEventChainHash,
  sha256,
  stateHash,
  type WorldState,
} from "../src/index.js";
import { kitchenState } from "./helpers.js";

describe("pure SHA-256 and canonical JSON", () => {
  it.each([
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    ["hello world", "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"],
  ])("matches the SHA-256 vector for %j", (input, expected) => {
    expect(sha256(input)).toBe(expected);
  });

  it("sorts object keys recursively without whitespace", () => {
    expect(canonicalJson({ z: 1, a: { y: true, b: null }, n: -0 }))
      .toBe('{"a":{"b":null,"y":true},"n":0,"z":1}');
  });

  it("chains the previous raw hash bytes with the canonical event", () => {
    const first = nextEventChainHash(EMPTY_EVENT_CHAIN_HASH, { z: 2, a: 1 });
    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(first).toBe(nextEventChainHash(EMPTY_EVENT_CHAIN_HASH, { a: 1, z: 2 }));
  });

  it("hashes every WorldState field except the hash itself and run identity", () => {
    const state = kitchenState();
    const world = state.world;
    const baseline = stateHash(world);
    expect(stateHash({ ...world, run_id: "run_otheridentity" })).toBe(baseline);
    expect(stateHash({ ...world, state_hash: "sha256:" + "f".repeat(64) })).toBe(baseline);

    for (const key of Object.keys(world).filter((entry) => entry !== "run_id" && entry !== "state_hash")) {
      const changed = cloneState(state).world as unknown as Record<string, unknown>;
      changed[key] = { changed: changed[key] };
      expect(stateHash(changed as unknown as WorldState), key).not.toBe(baseline);
    }
  });
});

describe("seeded PRNG", () => {
  it("returns the same immutable sequence for the same seed", () => {
    let left = new SeededRng("same-seed");
    let right = new SeededRng("same-seed");
    const leftValues: number[] = [];
    const rightValues: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      const l = left.nextUint32();
      const r = right.nextUint32();
      leftValues.push(l.value);
      rightValues.push(r.value);
      left = l.rng;
      right = r.rng;
    }
    expect(leftValues).toEqual(rightValues);
    expect(new Set(leftValues).size).toBeGreaterThan(1);
  });
});

describe("deterministic A*", () => {
  it("finds a shortest path", () => {
    const path = findPath({ width: 5, height: 5, blocked: [] }, { x: 0, y: 0 }, { x: 2, y: 2 });
    expect(path).not.toBeNull();
    expect(path).toHaveLength(5);
    expect(path?.[0]).toEqual({ x: 0, y: 0 });
    expect(path?.at(-1)).toEqual({ x: 2, y: 2 });
  });

  it("returns null for a blocked path", () => {
    const path = findPath(
      { width: 3, height: 3, blocked: [{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }] },
      { x: 0, y: 0 },
      { x: 0, y: 2 },
    );
    expect(path).toBeNull();
  });

  it("uses a stable y-then-x tie break", () => {
    const grid = { width: 4, height: 4, blocked: [] };
    const first = findPath(grid, { x: 1, y: 1 }, { x: 2, y: 2 });
    const second = findPath(grid, { x: 1, y: 1 }, { x: 2, y: 2 });
    expect(first).toEqual(second);
    expect(first).toEqual([{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }]);
  });

  it("re-routes deterministically when a formerly open tile becomes blocked", () => {
    const initial = findPath({ width: 5, height: 3, blocked: [] }, { x: 0, y: 1 }, { x: 4, y: 1 });
    const rerouted = findPath(
      { width: 5, height: 3, blocked: [{ x: 2, y: 1 }] },
      { x: 0, y: 1 },
      { x: 4, y: 1 },
    );
    expect(initial).toContainEqual({ x: 2, y: 1 });
    expect(rerouted).not.toContainEqual({ x: 2, y: 1 });
    expect(rerouted?.at(-1)).toEqual({ x: 4, y: 1 });
  });
});
