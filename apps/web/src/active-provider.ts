import type { DecisionContext } from "@cog/contracts";

import type {
  ProposalProvider,
  ProviderRateLimits,
  ProviderRequestOptions,
  ProviderResult,
  RepairInstruction,
} from "./provider.js";

/** Stable scheduler dependency whose delegate can be changed from the settings panel. */
export class ActiveProvider implements ProposalProvider {
  #delegate: ProposalProvider;

  constructor(initial: ProposalProvider) {
    this.#delegate = initial;
  }

  get id(): string {
    return this.#delegate.id;
  }

  get rateLimits(): ProviderRateLimits | undefined {
    return this.#delegate.rateLimits;
  }

  select(provider: ProposalProvider): void {
    this.#delegate = provider;
  }

  async request(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: ProviderRequestOptions,
  ): Promise<ProviderResult> {
    return await this.#delegate.request(context, repair, options);
  }
}
