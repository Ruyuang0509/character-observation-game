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

function versionedWorldConfig(contentVersion: string, sceneTemplateVersion: string): WorldConfig {
  const worldConfig = structuredClone(BUILT_IN_WORLD_CONFIG) as WorldConfig;
  return {
    ...worldConfig,
    content_version: contentVersion,
    scene_template_version: sceneTemplateVersion,
  };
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

  it("accepts the original art when only the world content version changes", () => {
    const worldConfig = versionedWorldConfig("author-story.2", "apt4.0");

    expect(validatedSnapshotWorldConfig({ world_config: worldConfig })).toBe(worldConfig);
    expect(validatedRunWorldConfig({ world_config: worldConfig })).toBe(worldConfig);
  });

  it("rejects and names an unbundled scene template version", () => {
    const worldConfig = versionedWorldConfig("author-story.2", "apt3.1");

    expect(() => validatedSnapshotWorldConfig({ world_config: worldConfig }))
      .toThrow(/場景美術資料無法載入.*scene_template_version=apt3\.1/u);
  });
});
