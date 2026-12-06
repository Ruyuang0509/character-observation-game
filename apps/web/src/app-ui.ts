import type { CommittedEvent, CurrentAction, WorldConfig } from "@cog/contracts";

const ACTION_ACTIVITY_LABELS: Readonly<Record<string, string>> = {
  move_to: "移動",
  talk_to: "交談",
  interact_with: "使用物件",
  use_item: "使用物品",
  wait: "等待",
};

const ACTIVE_AFFORDANCE_LABELS: Readonly<Record<string, string>> = {
  "睡一下": "睡覺",
};

export const EVENT_LOG_FOLLOW_THRESHOLD_PX = 48;

export interface EventLogScrollMetrics {
  readonly scrollHeight: number;
  readonly scrollTop: number;
  readonly clientHeight: number;
}

export function isEventLogNearBottom(metrics: EventLogScrollMetrics): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight
    <= EVENT_LOG_FOLLOW_THRESHOLD_PX;
}

function genericActionActivityLabel(type: string | undefined): string {
  if (type === undefined) return "無";
  const label = ACTION_ACTIVITY_LABELS[type];
  return label === undefined ? "進行活動" : label + (label.endsWith("中") ? "" : "中");
}

function ongoingActivityLabel(label: string): string {
  const activeLabel = ACTIVE_AFFORDANCE_LABELS[label] ?? label;
  return activeLabel + (activeLabel.endsWith("中") ? "" : "中");
}

export function currentActionActivityLabel(
  action: CurrentAction | null | undefined,
  worldConfig: WorldConfig,
): string {
  if (action === null || action === undefined) return "無";
  if (action.action_type === "interact_with" && action.affordance_id !== undefined) {
    const object = worldConfig.scene.objects.find((entry) =>
      entry.object_id === action.target_id);
    const affordance = object?.affordances.find((entry) =>
      entry.affordance_id === action.affordance_id);
    if (affordance !== undefined) return ongoingActivityLabel(affordance.label);
  }
  if (action.action_type === "use_item" && action.item_id !== undefined) {
    const item = worldConfig.items.find((entry) => entry.item_id === action.item_id);
    if (item !== undefined) return ongoingActivityLabel("使用" + item.name);
  }
  return genericActionActivityLabel(action.action_type);
}

/**
 * A map utterance remains readable for 24 displayed simulation ticks. The
 * selection is rebuilt solely from the displayed committed prefix, so seeking
 * or replaying cannot leak dialogue from a future event.
 */
export const SCENE_UTTERANCE_VISIBLE_TICKS = 24;

export interface VisibleSceneUtterance {
  readonly eventId: string;
  readonly actorId: string;
  readonly text: string;
}

export function sceneUtterancesForPrefix(
  displayedEvents: readonly CommittedEvent[],
  displayTick: number,
): VisibleSceneUtterance[] {
  const latestByActor = new Map<string, {
    readonly utterance: VisibleSceneUtterance;
    readonly seq: number;
    readonly tick: number;
  }>();
  for (const event of displayedEvents) {
    const text = event.payload["text"];
    if (event.type !== "utterance" || event.actor_id === null || typeof text !== "string") {
      continue;
    }
    latestByActor.set(event.actor_id, {
      utterance: { eventId: event.event_id, actorId: event.actor_id, text },
      seq: event.seq,
      tick: event.tick,
    });
  }
  return [...latestByActor.values()]
    .filter(({ tick }) => tick <= displayTick
      && displayTick - tick <= SCENE_UTTERANCE_VISIBLE_TICKS)
    .sort((left, right) => left.seq - right.seq)
    .map(({ utterance }) => utterance);
}

export type AppStatusTone = "info" | "warning" | "error" | "stop";

export interface AppStatus {
  readonly text: string;
  readonly tone: AppStatusTone;
}

export function appStatus(text: string, tone: AppStatusTone = "info"): AppStatus {
  return { text, tone };
}

export function playbackStatusTransition(current: AppStatus, paused: boolean): AppStatus {
  if (current.tone !== "info") return current;
  return appStatus(paused ? "已暫停。" : "觀察中…");
}
