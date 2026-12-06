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

function affordanceLabel(state: EngineState, output: ModelOutput): string {
  const object = state.worldConfig.scene.objects.find((entry) =>
    entry.object_id === output.target_id);
  return object?.affordances.find((entry) =>
    entry.affordance_id === output.affordance_id)?.label ?? "使用物件";
}

const SHARED_MEAL_AFFORDANCE_ID = "aff_share_table";

/**
 * At meal start, a companion may be present by reservation, a matching meal
 * action, or one of the four orthogonally adjacent tiles. At completion, only
 * a matching meal action proves that the companion also ate.
 */
function sharedMealCompanionIds(
  state: EngineState,
  actorId: string,
  output: ModelOutput,
  completed: boolean,
): string[] {
  const object = state.worldConfig.scene.objects.find((entry) =>
    entry.object_id === output.target_id);
  if (object === undefined) return [];
  const runtimeObject = state.world.objects.find((entry) =>
    entry.object_id === output.target_id);
  const occupiedBy: readonly string[] = runtimeObject?.occupied_by ?? [];
  return state.world.characters
    .filter((character) => {
      if (character.character_id === actorId || character.status !== "active") return false;
      const action = character.current_action;
      const isUsingTable = action?.action_type === "interact_with"
        && action.target_id === output.target_id
        && action.affordance_id === SHARED_MEAL_AFFORDANCE_ID;
      if (completed) return isUsingTable;
      const isReservedAtTable = occupiedBy.includes(character.character_id);
      const isBesideTable = character.location_id === object.location_id
        && Math.abs(character.position.x - object.tile.x)
          + Math.abs(character.position.y - object.tile.y) === 1;
      return isUsingTable || isReservedAtTable || isBesideTable;
    })
    .map((character) => character.character_id)
    .sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

function participantNames(
  state: EngineState,
  actorId: string,
  companionIds: readonly string[],
): string {
  const names = [
    profileName(state, actorId),
    ...companionIds.map((companionId) => profileName(state, companionId)),
  ];
  if (names.length === 2) return names.join("和");
  return names.slice(0, -1).join("、") + "和" + names.at(-1);
}

function sharedMealText(
  state: EngineState,
  actorId: string,
  output: ModelOutput,
  completed: boolean,
): string {
  const companions = sharedMealCompanionIds(state, actorId, output, completed);
  const target = targetName(state, output.target_id);
  if (companions.length === 0) {
    return profileName(state, actorId)
      + (completed ? "吃完了東西。" : "在" + target + "吃東西。");
  }
  return participantNames(state, actorId, companions)
    + (completed ? "一起吃完了東西。" : "在" + target + "一起吃東西。");
}

function completedActivityPhrase(activity: string): string {
  const phrases: Readonly<Record<string, string>> = {
    "睡一下": "睡了一會兒",
    "畫稿": "畫完了稿",
    "寫程式": "寫完了程式",
    "讀論文": "讀完了論文",
    "梳洗": "梳洗好了",
    "坐著換鞋": "換好了鞋",
    "拿點心": "拿好了點心",
    "煮東西": "煮好了東西",
    "一起吃東西": "一起吃完了東西",
    "坐著休息": "休息了一會兒",
    "看電視": "看完了電視",
    "靠窗看雨": "看了一會兒雨",
  };
  return phrases[activity] ?? "完成了「" + activity + "」";
}

export function actionStartedText(
  state: EngineState,
  actorId: string,
  output: ModelOutput,
): string {
  const actorName = profileName(state, actorId);
  const target = targetName(state, output.target_id);
  if (output.action_type === "interact_with") {
    if (output.affordance_id === SHARED_MEAL_AFFORDANCE_ID) {
      return sharedMealText(state, actorId, output, false);
    }
    const activity = affordanceLabel(state, output);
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

export function movementTimingText(
  state: EngineState,
  actorId: string,
  output: ModelOutput,
): string {
  return profileName(state, actorId) + "正在前往" + targetName(state, output.target_id) + "。";
}

export function actionCompletedText(
  state: EngineState,
  actorId: string,
  output: ModelOutput,
): string {
  const actorName = profileName(state, actorId);
  const target = targetName(state, output.target_id);

  if (output.action_type === "move_to") {
    const isObject = state.worldConfig.scene.objects.some((entry) =>
      entry.object_id === output.target_id);
    return actorName + "到了" + target + (isObject ? "旁。" : "。");
  }
  if (output.action_type === "interact_with") {
    if (output.affordance_id === SHARED_MEAL_AFFORDANCE_ID) {
      return sharedMealText(state, actorId, output, true);
    }
    return actorName + completedActivityPhrase(affordanceLabel(state, output)) + "。";
  }
  if (output.action_type === "talk_to") {
    return actorName + "對" + target + "說完了話。";
  }
  if (output.action_type === "use_item") {
    const item = targetName(state, output.item_id);
    if (output.item_mode === "give") {
      return actorName + "把" + item + "交給" + target + "了。";
    }
    if (output.item_mode === "place") {
      return actorName + "把" + item + "放到" + target + "了。";
    }
    return actorName + "用完了" + item + "。";
  }
  return actorName + "等了" + output.wait_minutes + "分鐘。";
}
