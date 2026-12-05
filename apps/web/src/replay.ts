import type { Position, SaveSnapshot, WorldState } from "@cog/contracts";
import { stateHash } from "@cog/engine";

import { PrefixPlayer, type PlayerSnapshot } from "./player.js";

export interface ReplayComparison {
  readonly stateVersion: number;
  readonly expected: string;
  readonly actual: string;
  readonly matches: boolean;
}

export interface PreparedReplay extends PlayerSnapshot {
  readonly comparisons: readonly ReplayComparison[];
  readonly matches: boolean;
}

export function prepareReplay(
  snapshot: SaveSnapshot,
  initialState: WorldState | Readonly<Record<string, Position>>,
  checkpoints: ReadonlyMap<number, WorldState>,
): PreparedReplay {
  // Verify every saved state version before creating the playback prefix. The
  // result must never depend on the UI timer or how quickly events are shown.
  const versions = new Set(snapshot.events.map((event) => event.state_version));
  versions.add(snapshot.state.state_version);
  const comparisons: ReplayComparison[] = [];
  let hasEveryCheckpoint = true;
  for (const version of [...versions].sort((left, right) => left - right)) {
    const checkpoint = checkpoints.get(version) ??
      (version === snapshot.state.state_version ? snapshot.state : undefined);
    if (checkpoint === undefined) {
      hasEveryCheckpoint = false;
      continue;
    }
    const expected = checkpoint.state_hash;
    const actual = stateHash(checkpoint);
    comparisons.push({ stateVersion: version, expected, actual, matches: expected === actual });
  }

  const player = new PrefixPlayer(initialState);
  player.enqueue(snapshot.events);
  const displayed = player.playAvailable();
  const isCompletePrefix = displayed.length === snapshot.events.length;
  const played = player.snapshot();
  return {
    ...played,
    comparisons,
    matches: isCompletePrefix && hasEveryCheckpoint && comparisons.length > 0 &&
      comparisons.every((entry) => entry.matches),
  };
}
