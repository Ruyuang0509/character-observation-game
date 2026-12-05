import type { Position, SaveSnapshot, WorldState } from "@cog/contracts";

export interface EventShape {
  event_id: string;
  seq: number;
  state_version: number;
  tick: number;
  type: string;
  actor_id: string | null;
  payload: Record<string, unknown>;
  cause_event_ids: string[];
  log_text: string;
}

export type SnapshotShape = SaveSnapshot;

export interface SceneFixtureShape {
  readonly simTick: number;
  readonly weather: WorldState["environment"]["weather"];
  readonly renderedPositions?: Readonly<Record<string, Position>>;
  readonly focusTargetId?: string;
  readonly focusActorId?: string;
}

export interface SceneTraceHashShape {
  readonly prefixLength: number;
  readonly seq: number;
  readonly hash: string;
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
  traceHashesForTest: (
    snapshot: SnapshotShape,
    prefixLengths?: readonly number[],
  ) => SceneTraceHashShape[];
  setSceneFixtureForTest: (fixture: SceneFixtureShape) => void;
}

declare global {
  interface Window {
    __cog?: DebugSurface;
  }
}
