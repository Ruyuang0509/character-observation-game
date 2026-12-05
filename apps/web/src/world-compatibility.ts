import type { SaveSnapshot, WorldConfig } from "@cog/contracts";

import { assertAnimationsAvailable } from "./animation-registry.js";
import type { RunSummary } from "./api.js";
import { loadSceneArtForWorld } from "./scene-art.js";

function validatedWorldConfig(worldConfig: WorldConfig): WorldConfig {
  loadSceneArtForWorld(worldConfig);
  assertAnimationsAvailable(worldConfig);
  return worldConfig;
}

export function validatedSnapshotWorldConfig(
  snapshot: Pick<SaveSnapshot, "world_config">,
): WorldConfig {
  return validatedWorldConfig(snapshot.world_config);
}

export function validatedRunWorldConfig(
  summary: Pick<RunSummary, "world_config">,
): WorldConfig {
  return validatedWorldConfig(summary.world_config);
}

export function assertWorldAssetsAvailable(worldConfig: WorldConfig): void {
  validatedWorldConfig(worldConfig);
}
