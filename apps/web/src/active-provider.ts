import type { DecisionContext } from "@cog/contracts";
import type { ProposalProvider as AnthropicProposalProvider } from "@cog/provider-anthropic";

import type {
  ProposalProvider,
  ProviderRateLimits,
  ProviderRequestOptions,
  ProviderResult,
  RepairInstruction,
} from "./provider.js";

/** Stable scheduler dependency whose delegate can be changed from the settings panel. */
export class ActiveProvider implements ProposalProvider {
  #delegate: ProposalProvider | AnthropicProposalProvider;
  readonly #selectionListeners = new Set<() => void>();

  constructor(initial: ProposalProvider | AnthropicProposalProvider) {
    this.#delegate = initial;
  }

  get id(): string {
    return this.#delegate.id;
  }

  get rateLimits(): ProviderRateLimits | undefined {
    return this.#delegate.rateLimits;
  }

  select(provider: ProposalProvider | AnthropicProposalProvider): void {
    this.#delegate = provider;
    for (const listener of this.#selectionListeners) listener();
  }

  onSelectionChange(listener: () => void): () => void {
    this.#selectionListeners.add(listener);
    return () => { this.#selectionListeners.delete(listener); };
  }

  async request(
    context: DecisionContext,
    repair?: RepairInstruction,
    options?: ProviderRequestOptions,
  ): Promise<ProviderResult> {
    const request = this.#delegate.request as unknown as (
      requestContext: DecisionContext,
      requestRepair?: RepairInstruction,
      requestOptions?: ProviderRequestOptions,
    ) => Promise<ProviderResult>;
    return await request.call(this.#delegate, context, repair, options);
  }
}
