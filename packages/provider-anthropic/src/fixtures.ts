import type { DecisionContext } from "@cog/contracts";

import { buildAnthropicRequest, type BuildRequestConfig } from "./request.ts";
import { requestFixtureKey } from "./provider.ts";
import type {
  ProposalProvider,
  ProviderRateLimits,
  ProviderResult,
  RecordableProvider,
  RepairInstruction,
  RequestOptions,
  UsageEntry,
} from "./types.ts";

export interface RecordedFixture {
  readonly version: 1;
  readonly key: string;
  readonly output: unknown;
  readonly latencyMs: number;
  readonly usage: readonly UsageEntry[];
}

export interface FixtureStore {
  get(key: string): Promise<RecordedFixture | undefined>;
  set(key: string, value: RecordedFixture): Promise<void>;
}

export class MemoryFixtureStore implements FixtureStore {
  readonly #fixtures = new Map<string, RecordedFixture>();

  async get(key: string): Promise<RecordedFixture | undefined> {
    return this.#fixtures.get(key);
  }

  async set(key: string, value: RecordedFixture): Promise<void> {
    this.#fixtures.set(key, value);
  }
}

export class RecordingProvider implements ProposalProvider {
  readonly id: string;
  readonly rateLimits: ProviderRateLimits | undefined;
  readonly #inner: RecordableProvider;
  readonly #store: FixtureStore;

  constructor(inner: RecordableProvider, store: FixtureStore) {
    this.#inner = inner;
    this.#store = store;
    this.id = `recording:${inner.id}`;
    this.rateLimits = inner.rateLimits;
  }

  async request(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: RequestOptions,
  ): Promise<ProviderResult> {
    const detailed = await this.#inner.requestDetailed(context, repair, options);
    if (detailed.result.kind === "success") {
      await this.#store.set(detailed.fixtureKey, {
        version: 1,
        key: detailed.fixtureKey,
        output: detailed.result.output,
        latencyMs: detailed.result.latencyMs,
        usage: detailed.usage,
      });
    }
    return detailed.result;
  }
}

export interface ReplayProviderOptions extends BuildRequestConfig {
  readonly onMiss: "error" | "bad_output";
}

export class ReplayProvider implements ProposalProvider {
  readonly id = "anthropic-replay";
  readonly #store: FixtureStore;
  readonly #options: ReplayProviderOptions;

  constructor(store: FixtureStore, options: ReplayProviderOptions) {
    this.#store = store;
    this.#options = options;
  }

  async request(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: RequestOptions,
  ): Promise<ProviderResult> {
    const request = buildAnthropicRequest(context, repair, options, this.#options);
    const key = await requestFixtureKey(request);
    const fixture = await this.#store.get(key);
    if (fixture !== undefined) {
      return { kind: "success", output: fixture.output, latencyMs: fixture.latencyMs };
    }
    if (this.#options.onMiss === "error") {
      throw new Error(`No recorded Anthropic fixture for request ${key}`);
    }
    return { kind: "bad_output", latencyMs: 0 };
  }
}
