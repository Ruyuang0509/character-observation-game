import type { WorldConfig } from "@cog/contracts";

export const ANIMATION_REGISTRY = new Set([
  "cook",
  "open_fridge",
  "sit",
  "watch_screen",
  "talk_gesture",
  "walk",
  "idle",
  "sleep",
  "work_desk",
  "wash",
]);

export function assertAnimationsAvailable(worldConfig: WorldConfig): void {
  const missing = worldConfig.scene.objects.flatMap((object) =>
    object.affordances
      .map((affordance) => affordance.animation_key)
      .filter((key) => !ANIMATION_REGISTRY.has(key)));
  if (missing.length > 0) {
    throw new Error("內容包含未登錄的動畫：" + [...new Set(missing)].join("、"));
  }
}
