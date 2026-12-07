import { afterEach, describe, expect, it, vi } from "vitest";

import { createBuiltInSample } from "@cog/engine";

import { projectDisplayState, type DisplayProjection } from "./player.js";

type DependencyList = readonly unknown[] | undefined;
type Effect = () => void | (() => void);

interface EffectSlot {
  readonly dependencies: DependencyList;
  readonly cleanup?: () => void;
}

interface PendingEffect {
  readonly effect: Effect;
  readonly index: number;
  readonly dependencies: DependencyList;
}

function dependenciesChanged(
  previous: DependencyList,
  next: DependencyList,
): boolean {
  if (previous === undefined || next === undefined) return true;
  return previous.length !== next.length
    || previous.some((value, index) => !Object.is(value, next[index]));
}

class ComponentHookHarness {
  private readonly states: unknown[] = [];
  private readonly memos: Array<{
    readonly dependencies: DependencyList;
    readonly value: unknown;
  }> = [];
  private readonly refs: Array<{ current: unknown }> = [];
  private readonly effects: Array<EffectSlot | undefined> = [];
  private pendingEffects: PendingEffect[] = [];
  private stateIndex = 0;
  private memoIndex = 0;
  private refIndex = 0;
  private effectIndex = 0;
  private dirty = false;

  useState<T>(initial: T | (() => T)): [T, (next: T | ((current: T) => T)) => void] {
    const index = this.stateIndex;
    this.stateIndex += 1;
    if (index >= this.states.length) {
      this.states[index] = typeof initial === "function"
        ? (initial as () => T)()
        : initial;
    }
    return [this.states[index] as T, (next) => {
      const current = this.states[index] as T;
      const value = typeof next === "function"
        ? (next as (current: T) => T)(current)
        : next;
      if (Object.is(current, value)) return;
      this.states[index] = value;
      this.dirty = true;
    }];
  }

  useMemo<T>(factory: () => T, dependencies: DependencyList): T {
    const index = this.memoIndex;
    this.memoIndex += 1;
    const previous = this.memos[index];
    if (previous !== undefined
      && !dependenciesChanged(previous.dependencies, dependencies)) {
      return previous.value as T;
    }
    const value = factory();
    this.memos[index] = { dependencies, value };
    return value;
  }

  useRef<T>(initial: T): { current: T } {
    const index = this.refIndex;
    this.refIndex += 1;
    if (index >= this.refs.length) this.refs[index] = { current: initial };
    return this.refs[index] as { current: T };
  }

  useEffect(effect: Effect, dependencies: DependencyList): void {
    const index = this.effectIndex;
    this.effectIndex += 1;
    const previous = this.effects[index];
    if (previous !== undefined
      && !dependenciesChanged(previous.dependencies, dependencies)) return;
    this.pendingEffects.push({ effect, index, dependencies });
  }

  render<T>(component: () => T): T {
    let output: T | undefined;
    let pass = 0;
    do {
      if (pass >= 20) throw new Error("Component hook harness did not settle");
      pass += 1;
      this.dirty = false;
      this.stateIndex = 0;
      this.memoIndex = 0;
      this.refIndex = 0;
      this.effectIndex = 0;
      this.pendingEffects = [];
      output = component();
      for (const pending of this.pendingEffects) {
        this.effects[pending.index]?.cleanup?.();
        const cleanup = pending.effect();
        this.effects[pending.index] = {
          dependencies: pending.dependencies,
          ...(typeof cleanup === "function" ? { cleanup } : {}),
        };
      }
    } while (this.dirty);
    return output as T;
  }
}

const hookHarness = vi.hoisted(() => ({
  current: undefined as ComponentHookHarness | undefined,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const current = (): ComponentHookHarness => {
    if (hookHarness.current === undefined) {
      throw new Error("Missing component hook harness");
    }
    return hookHarness.current;
  };
  return {
    ...actual,
    useCallback: <T extends (...args: never[]) => unknown>(
      callback: T,
      dependencies: DependencyList,
    ): T => current().useMemo(() => callback, dependencies),
    useEffect: (effect: Effect, dependencies?: readonly unknown[]): void => {
      current().useEffect(effect, dependencies);
    },
    useMemo: <T>(factory: () => T, dependencies: DependencyList): T =>
      current().useMemo(factory, dependencies),
    useRef: <T>(initial: T): { current: T } => current().useRef(initial),
    useState: <T>(initial: T | (() => T)) => current().useState(initial),
  };
});

vi.mock("@pixi/react", () => ({
  Application: "mock-pixi-application",
  extend: (): void => undefined,
  useApplication: () => ({
    app: {
      render: (): void => undefined,
      ticker: {
        start: (): void => undefined,
        stop: (): void => undefined,
      },
    },
  }),
  useTick: (): void => undefined,
}));

vi.mock("pixi.js", () => ({
  Container: class {},
  Graphics: class {},
  Text: class {},
}));

import { ApartmentScene } from "./scene.js";

function countStatusAnnouncements(node: unknown): number {
  if (Array.isArray(node)) {
    return node.reduce((count, child) => count + countStatusAnnouncements(child), 0);
  }
  if (node === null || typeof node !== "object") return 0;
  const props = (node as { readonly props?: Record<string, unknown> }).props;
  if (props === undefined) return 0;
  return (props["role"] === "status" ? 1 : 0)
    + countStatusAnnouncements(props["children"]);
}

afterEach(() => {
  hookHarness.current = undefined;
  vi.restoreAllMocks();
});

describe("scene life-trace notice", () => {
  it("announces and warns once when replay returns to the same unmapped state", () => {
    const sample = createBuiltInSample();
    const mapped = projectDisplayState(sample.world, []);
    const unmapped: DisplayProjection = {
      ...mapped,
      items: mapped.items.filter((item) => item.item_id !== "itm_umbrella"),
    };
    const eventPrefix = [] as const;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const harness = new ComponentHookHarness();
    hookHarness.current = harness;

    const announcements = [unmapped, mapped, unmapped].map((projection) =>
      countStatusAnnouncements(harness.render(() => ApartmentScene({
        worldConfig: sample.worldConfig,
        profiles: sample.profiles,
        projection,
        eventPrefix,
        paused: true,
      }))));

    expect(announcements).toEqual([1, 0, 0]);
    expect(announcements.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
