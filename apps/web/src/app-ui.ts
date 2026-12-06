import type {
  CommittedEvent,
  CurrentAction,
  ErrorResponse,
  RestoreIssue,
  SaveSnapshot,
  WorldConfig,
} from "@cog/contracts";

import type { BudgetLimits, BudgetUsage } from "./budget-guard.js";

export type ProviderKind = "mock" | "anthropic";

export interface ProviderModeControl {
  readonly locked: boolean;
  readonly switchTarget: ProviderKind | null;
  readonly explanation: string | null;
  readonly switchActionLabel: string | null;
}

export function providerModeControl(
  current: ProviderKind,
  runLoaded: boolean,
): ProviderModeControl {
  if (!runLoaded) {
    return {
      locked: false,
      switchTarget: null,
      explanation: null,
      switchActionLabel: null,
    };
  }
  const currentLabel = current === "anthropic" ? "Claude" : "模擬";
  const target: ProviderKind = current === "anthropic" ? "mock" : "anthropic";
  const targetLabel = target === "anthropic" ? "Claude" : "模擬";
  return {
    locked: true,
    switchTarget: target,
    explanation: `此遊戲局固定使用${currentLabel}供應商。要改用${targetLabel}，請建立新的遊戲局。`,
    switchActionLabel: `改用${targetLabel}並建立新遊戲局`,
  };
}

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

const RESTORE_ISSUE_LABELS: Readonly<Record<RestoreIssue["code"], string>> = {
  PLAN_EVIDENCE_MISSING: "缺少計畫證據",
  PATH_EVIDENCE_MISSING: "缺少路徑證據",
  OWNER_EVIDENCE_MISSING: "缺少持有者證據",
  REPLAY_EVIDENCE_MISSING: "缺少回放證據",
  VERSION_EVIDENCE_MISSING: "缺少版本證據",
  FACT_TEXT_EVIDENCE_MISSING: "缺少事實文字證據",
  ENTERTAINMENT_EVIDENCE_MISSING: "缺少娛樂狀態證據",
  PAYLOAD_VERSION_UNSUPPORTED: "事件內容版本不支援",
};

export interface RestoreIssuePresentation {
  readonly code: RestoreIssue["code"];
  readonly label: string;
  readonly location: string;
  readonly detail: string;
}

export function presentRestoreIssue(issue: RestoreIssue): RestoreIssuePresentation {
  return {
    code: issue.code,
    label: RESTORE_ISSUE_LABELS[issue.code],
    location: `定位：角色 ${issue.actor_id ?? "未提供"}、事件 ${issue.event_id ?? "未提供"}、物品 ${issue.item_id ?? "未提供"}`,
    detail: issue.detail,
  };
}

export function restoreIssuesFromResponse(
  response: ErrorResponse | null,
): readonly RestoreIssue[] {
  if (response?.error.code !== "SCHEMA_INVALID") return [];
  return response.error.restore_issues ?? [];
}

export function unsupportedRestoreVersionMessage(
  snapshot: Pick<SaveSnapshot, "versions">,
): string {
  return `無法還原：不支援規則版本 ${snapshot.versions.ruleset_version}。`;
}

export interface TextOnlyPlaybackEntry {
  readonly eventId: string;
  readonly seq: number;
  readonly text: string;
  readonly utterance: string | null;
}

export function textOnlyPlaybackEntries(
  events: readonly CommittedEvent[],
): TextOnlyPlaybackEntry[] {
  return events.map((event) => ({
    eventId: event.event_id,
    seq: event.seq,
    text: event.log_text,
    utterance: event.type === "utterance" && typeof event.payload["text"] === "string"
      ? event.payload["text"]
      : null,
  }));
}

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

function ongoingActivityLabel(label: string): string | null {
  const activeLabel = Object.hasOwn(ACTIVE_AFFORDANCE_LABELS, label)
    ? ACTIVE_AFFORDANCE_LABELS[label]
    : label;
  if (activeLabel === undefined || activeLabel.trim().length === 0) return null;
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
    if (affordance !== undefined) {
      const label = ongoingActivityLabel(affordance.label);
      if (label !== null) return label;
    }
  }
  if (action.action_type === "use_item" && action.item_id !== undefined) {
    const item = worldConfig.items.find((entry) => entry.item_id === action.item_id);
    if (item !== undefined) {
      const label = ongoingActivityLabel("使用" + item.name);
      if (label !== null) return label;
    }
  }
  return genericActionActivityLabel(action.action_type);
}

export interface EventLogFollower {
  readonly isFollowing: () => boolean;
  readonly followNewEvents: () => void;
  readonly resumeFollowing: () => void;
  readonly dispose: () => void;
}

/**
 * Owns the event log's DOM scroll state. New rows only move the viewport while
 * following is enabled; the jump control is the explicit way to resume it.
 */
export function attachEventLogFollower(
  log: HTMLElement,
  jumpControl: HTMLButtonElement,
): EventLogFollower {
  let following = true;
  let lastScrollTop = log.scrollTop;

  const syncJumpControl = (): void => {
    jumpControl.hidden = following;
  };
  const handleScroll = (): void => {
    const scrollTop = log.scrollTop;
    // Following only ever moves the viewport down and appended rows never move
    // it up, so an upward move is the reader's own: leave follow mode at once,
    // or the next row at 4x would pull a small upward scroll back down.
    const movedUp = scrollTop < lastScrollTop;
    const movedDown = scrollTop > lastScrollTop;
    lastScrollTop = scrollTop;
    const nearBottom = isEventLogNearBottom(log);
    // A resize can shrink the scroll range and clamp scrollTop upward while
    // the viewport is still at the bottom; that is not the reader leaving.
    const atBottom = log.scrollHeight - scrollTop - log.clientHeight <= 1;
    if (following && ((movedUp && !atBottom) || !nearBottom)) {
      following = false;
    } else if (!following && nearBottom && movedDown) {
      following = true;
      log.scrollTop = log.scrollHeight;
      lastScrollTop = log.scrollTop;
    }
    syncJumpControl();
  };
  const resumeFollowing = (): void => {
    following = true;
    log.scrollTop = log.scrollHeight;
    lastScrollTop = log.scrollTop;
    syncJumpControl();
  };
  const followNewEvents = (): void => {
    if (!following) return;
    log.scrollTop = log.scrollHeight;
    lastScrollTop = log.scrollTop;
  };

  log.addEventListener("scroll", handleScroll);
  jumpControl.addEventListener("click", resumeFollowing);
  syncJumpControl();

  return {
    isFollowing: () => following,
    followNewEvents,
    resumeFollowing,
    dispose: () => {
      log.removeEventListener("scroll", handleScroll);
      jumpControl.removeEventListener("click", resumeFollowing);
    },
  };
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
  const selected: VisibleSceneUtterance[] = [];
  const seenActors = new Set<string>();
  for (let index = displayedEvents.length - 1; index >= 0; index -= 1) {
    const event = displayedEvents[index];
    if (event === undefined) continue;
    if (event.tick > displayTick) continue;
    if (displayTick - event.tick > SCENE_UTTERANCE_VISIBLE_TICKS) break;
    const text = event.payload["text"];
    if (event.type !== "utterance" || event.actor_id === null
        || typeof text !== "string" || seenActors.has(event.actor_id)) {
      continue;
    }
    seenActors.add(event.actor_id);
    selected.push({ eventId: event.event_id, actorId: event.actor_id, text });
  }
  return selected.reverse();
}

export type AppStatusTone = "info" | "warning" | "error" | "stop";

export interface AppStatus {
  readonly text: string;
  readonly tone: AppStatusTone;
  readonly tracksPlayback?: boolean;
}

export function appStatus(text: string, tone: AppStatusTone = "info"): AppStatus {
  return { text, tone };
}

export function playbackStatusTransition(_current: AppStatus, paused: boolean): AppStatus {
  if (_current.tone !== "info") return _current;
  return { ...appStatus(paused ? "已暫停。" : "觀察中…"), tracksPlayback: true };
}

interface BudgetStatusEntry {
  readonly label: string;
  readonly usage: number;
  readonly limit: number;
}

function applicableBudgetWarning(
  usage: BudgetUsage,
  limits: BudgetLimits,
): AppStatus | null {
  const entries: readonly BudgetStatusEntry[] = [
    { label: "呼叫次數", usage: usage.calls, limit: limits.maxCalls },
    { label: "token 數", usage: usage.tokens, limit: limits.maxTokens },
    { label: "美元金額", usage: usage.usd, limit: limits.maxUsd },
  ];
  const warning = entries.find((entry) => Number.isFinite(entry.limit)
    && entry.limit > 0
    && entry.usage / entry.limit >= 0.8
    && entry.usage < entry.limit);
  return warning === undefined
    ? null
    : appStatus(`本局${warning.label}已使用八成。`, "warning");
}

export interface AppStatusContext {
  readonly paused: boolean;
  readonly lockLost: boolean;
  readonly stopMessage: string | null;
  readonly budgetUsage: BudgetUsage;
  readonly budgetLimits: BudgetLimits;
}

export interface ObservationStartEligibility {
  readonly worldLoaded: boolean;
  readonly replaying: boolean;
  readonly lockLost: boolean;
  readonly stopped: boolean;
  readonly providerUsable: boolean;
}

export function isObservationStartEligible(
  eligibility: ObservationStartEligibility,
): boolean {
  return eligibility.worldLoaded
    && !eligibility.replaying
    && !eligibility.lockLost
    && !eligibility.stopped
    && eligibility.providerUsable;
}

/** Resolve transient notices against the authoritative state that can block playback. */
export function displayedAppStatus(
  current: AppStatus,
  context: AppStatusContext,
): AppStatus {
  if (context.lockLost) return appStatus("另一個分頁已接手", "error");
  if (context.stopMessage !== null) return appStatus(context.stopMessage, "stop");
  if (current.tone === "error" || current.tone === "stop" || current.tone === "warning") {
    return current;
  }
  const warning = applicableBudgetWarning(context.budgetUsage, context.budgetLimits);
  if (warning !== null) return warning;
  return current.tracksPlayback === true
    ? playbackStatusTransition(current, context.paused)
    : current;
}
