import type { ModelOutput } from "@cog/contracts";

import { characterById, profileName } from "./state.js";
import type { EngineState } from "./types.js";

function targetName(state: EngineState, targetId: string): string {
  if (targetId === "none") return "原地";
  if (targetId === "room") return "房間裡的人";
  const character = characterById(state, targetId);
  if (character !== undefined) return profileName(state, targetId);
  return state.worldConfig.scene.objects.find((entry) => entry.object_id === targetId)?.name ??
    state.worldConfig.scene.locations.find((entry) => entry.location_id === targetId)?.name ??
    state.runtime.items[targetId]?.definition.name ??
    targetId;
}

export function actionStartedText(
  state: EngineState,
  actorId: string,
  output: ModelOutput,
): string {
  const actorName = profileName(state, actorId);
  const target = targetName(state, output.target_id);
  if (output.action_type === "interact_with") {
    const object = state.worldConfig.scene.objects.find((entry) =>
      entry.object_id === output.target_id);
    const activity = object?.affordances.find((entry) =>
      entry.affordance_id === output.affordance_id)?.label ?? "使用物件";
    return actorName + "開始在" + target + activity + "。";
  }
  if (output.action_type === "move_to") return actorName + "開始前往" + target + "。";
  if (output.action_type === "talk_to") return actorName + "開始對" + target + "說話。";
  if (output.action_type === "use_item") {
    const item = targetName(state, output.item_id);
    const activity = output.item_mode === "give"
      ? "把" + item + "交給"
      : "把" + item + "放到";
    return output.item_mode === "consume"
      ? actorName + "開始使用" + item + "，目標是自己。"
      : actorName + "開始" + activity + target + "。";
  }
  const location = characterById(state, actorId)?.location_id ?? "原地";
  return actorName + "開始在" + targetName(state, location) + "等待" +
    output.wait_minutes + "分鐘。";
}
