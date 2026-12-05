import { describe, expect, it } from "vitest";

import type { WorldConfig } from "@cog/contracts";
import { BUILT_IN_WORLD_CONFIG } from "@cog/engine";

import {
  validatedRunWorldConfig,
  validatedSnapshotWorldConfig,
} from "./world-compatibility.js";

function unsupportedWorldConfig(): WorldConfig {
  const worldConfig = structuredClone(BUILT_IN_WORLD_CONFIG) as WorldConfig;
  return { ...worldConfig, content_version: "apt3.1" };
}

const unsupportedSceneMessage = /場景美術資料無法載入.*scene_id=scn_apartment.*content_version=apt3\.1/u;

describe("world/scene compatibility at run boundaries", () => {
  it("rejects importing an apt3.1 save before accepting its world config", () => {
    expect(() => validatedSnapshotWorldConfig({
      world_config: unsupportedWorldConfig(),
    })).toThrow(unsupportedSceneMessage);
  });

  it("rejects reattaching an apt3.1 run before accepting its world config", () => {
    expect(() => validatedRunWorldConfig({
      world_config: unsupportedWorldConfig(),
    })).toThrow(unsupportedSceneMessage);
  });

  it("accepts the bundled apt4.0 world for imports and reattachment", () => {
    expect(validatedSnapshotWorldConfig({ world_config: BUILT_IN_WORLD_CONFIG })).toBe(BUILT_IN_WORLD_CONFIG);
    expect(validatedRunWorldConfig({ world_config: BUILT_IN_WORLD_CONFIG })).toBe(BUILT_IN_WORLD_CONFIG);
  });
});
