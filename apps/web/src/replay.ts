import type { Position, SaveSnapshot, WorldState } from "@cog/contracts";
import {
  BUILT_IN_PROFILES,
  BUILT_IN_WORLD_CONFIG,
  createBuiltInSample,
  createEngineState,
  stateHash,
} from "@cog/engine";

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

const REPLAY_ENGINE_VERSION = "0.1.0";

export class ReplayUnavailableError extends Error {
  public constructor(message: string) {
    super("無法從頭回放：" + message);
    this.name = "ReplayUnavailableError";
  }
}

/**
 * Reconstruct the same state that POST /v1/runs creates. A replay must never
 * use the saved final state as its event-zero base.
 */
export function reconstructReplayInitialState(snapshot: SaveSnapshot): WorldState {
  if (snapshot.versions.engine_version !== REPLAY_ENGINE_VERSION) {
    throw new ReplayUnavailableError(
      `存檔使用引擎版本 ${snapshot.versions.engine_version}，目前只支援 ${REPLAY_ENGINE_VERSION}。`,
    );
  }

  const builtInIds = new Set(BUILT_IN_PROFILES.map((profile) => profile.character_id));
  const usesBuiltInOpening = snapshot.world_config.world_id === BUILT_IN_WORLD_CONFIG.world_id &&
    snapshot.profiles.length === BUILT_IN_PROFILES.length &&
    snapshot.profiles.every((profile) => builtInIds.has(profile.character_id));
  if (usesBuiltInOpening) {
    return {
      ...createBuiltInSample(snapshot.seed).world,
      run_id: snapshot.run_id,
    };
  }

  const firstLocation = snapshot.world_config.scene.locations[0];
  if (firstLocation === undefined) {
    throw new ReplayUnavailableError("存檔的世界沒有初始區域。");
  }
  const blocked = new Set(snapshot.world_config.scene.grid.blocked_tiles.map(
    (position) => position.x + "," + position.y,
  ));
  const positions: Position[] = [];
  for (let y = firstLocation.bounds.y; y < firstLocation.bounds.y + firstLocation.bounds.h; y += 1) {
    for (let x = firstLocation.bounds.x; x < firstLocation.bounds.x + firstLocation.bounds.w; x += 1) {
      if (!blocked.has(x + "," + y)) positions.push({ x, y });
    }
  }
  if (positions.length < snapshot.profiles.length) {
    throw new ReplayUnavailableError("初始區域沒有足夠的可走格可重建角色位置。");
  }

  const characters = snapshot.profiles.map((profile, index) => ({
    character_id: profile.character_id,
    entity_version: 1,
    status: "active" as const,
    location_id: firstLocation.location_id,
    position: { ...positions[index] as Position },
    current_action: null,
    needs: { hunger: 40, energy: 40, social: 40, fun: 40 },
    mood: { valence: 0, arousal: 30, label: "calm" as const },
    inventory: [],
    short_term_intent: null,
    conversation_id: null,
  })) as WorldState["characters"];
  return createEngineState({
    worldConfig: snapshot.world_config,
    profiles: snapshot.profiles,
    runId: snapshot.run_id,
    seed: snapshot.seed,
    characters,
    itemHolders: Object.fromEntries(snapshot.world_config.items.map((item) => [
      item.item_id,
      { kind: "location" as const, id: firstLocation.location_id },
    ])),
  }).world;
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
