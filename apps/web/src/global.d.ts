import type { CommittedEvent, Position, SaveSnapshot } from "@cog/contracts";

export {};

declare global {
  interface Window {
    __cog?: {
      providerRequestCount: number;
      schedulerErrorResponseCount: number;
      replayHashMatches: boolean | null;
      replayComparisons: Array<{ stateVersion: number; expected: string; actual: string; matches: boolean }>;
      replayAnimationRunning: boolean;
      renderedPositions: Record<string, Position>;
      currentRunId: string | null;
      runLockEpoch: number | null;
      displayedEvents: CommittedEvent[];
      displayTick: number;
      idle: boolean;
      lastExport: SaveSnapshot | null;
      advanceForTest: (ticks: number) => Promise<void>;
      flushDecisions: () => Promise<void>;
    };
  }
}
