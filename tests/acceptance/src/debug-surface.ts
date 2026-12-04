export interface EventShape {
  event_id: string;
  seq: number;
  state_version: number;
  tick: number;
  type: string;
  actor_id: string | null;
  payload: Record<string, unknown>;
  log_text: string;
}

export interface SnapshotShape {
  state: {
    state_version: number;
    sim_tick: number;
    state_hash: string;
  };
  events: EventShape[];
}

export interface DebugSurface {
  currentRunId: string | null;
  providerRequestCount: number;
  schedulerErrorResponseCount: number;
  displayedEvents: EventShape[];
  displayTick: number;
  idle: boolean;
  renderedPositions: Record<string, { x: number; y: number }>;
  replayHashMatches: boolean | null;
  replayAnimationRunning: boolean;
  replayComparisons: Array<{ stateVersion: number; expected: string; actual: string; matches: boolean }>;
  lastExport: SnapshotShape | null;
  advanceForTest: (ticks: number) => Promise<void>;
  flushDecisions: () => Promise<void>;
}

declare global {
  interface Window {
    __cog?: DebugSurface;
  }
}
