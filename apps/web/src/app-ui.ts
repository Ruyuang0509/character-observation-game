import type {
  CommittedEvent,
  CurrentAction,
  ErrorResponse,
  RestoreIssue,
  SaveSnapshot,
  WorldConfig,
} from "@cog/contracts";

import type { BudgetLimits, BudgetUsage } from "./budget-guard.js";
import { ambientLineText } from "./ambient-lines.js";
import type { SimulationSpeed } from "./scheduler.js";

export type ProviderKind = "mock" | "anthropic";

const SIMULATION_SPEEDS = [0.5, 1, 2, 4] as const;

export interface SimulationSpeedOption {
  readonly value: SimulationSpeed;
  readonly selected: boolean;
  readonly disabled: boolean;
}

export function cappedSpeedForProvider(
  providerKind: ProviderKind,
  speed: SimulationSpeed,
): SimulationSpeed {
  return providerKind === "anthropic" && speed > 1 ? 1 : speed;
}

export function simulationSpeedOptions(
  providerKind: ProviderKind,
  selectedSpeed: SimulationSpeed,
): SimulationSpeedOption[] {
  return SIMULATION_SPEEDS.map((value) => ({
    value,
    selected: selectedSpeed === value,
    disabled: providerKind === "anthropic" && value > 1,
  }));
}

export const PAID_SPEED_NOTICE = "付費模式先限 1×，避免角色反應排隊延遲。";

export function paidSpeedNotice(providerKind: ProviderKind): string | null {
  return providerKind === "anthropic" ? PAID_SPEED_NOTICE : null;
}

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
  readonly ambientText: string | null;
  readonly utterance: string | null;
}

export function textOnlyPlaybackEntries(
  events: readonly CommittedEvent[],
): TextOnlyPlaybackEntry[] {
  return events.map((event) => ({
    eventId: event.event_id,
    seq: event.seq,
    text: event.log_text,
    ambientText: ambientLineText(event),
    utterance: event.type === "utterance" && typeof event.payload["text"] === "string"
      ? event.payload["text"]
      : null,
  }));
}

function isRestorePlaybackEvent(value: unknown): value is CommittedEvent {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  const payload = event["payload"];
  return typeof event["event_id"] === "string"
    && Number.isSafeInteger(event["seq"])
    && typeof event["type"] === "string"
    && typeof event["log_text"] === "string"
    && payload !== null
    && typeof payload === "object"
    && !Array.isArray(payload);
}

/** Returns only an event collection that diagnostic text playback can safely render. */
export function restorePlaybackEvents(events: unknown): readonly CommittedEvent[] | null {
  return Array.isArray(events) && events.every(isRestorePlaybackEvent)
    ? events
    : null;
}

export const EVENT_LOG_PAGE_SIZE = 500;

/** Coordinates the one reload that may own the displayed event-log snapshot. */
export class EventLogReloadLock {
  #pending = false;

  get pending(): boolean {
    return this.#pending;
  }

  tryStart(): boolean {
    if (this.#pending) return false;
    this.#pending = true;
    return true;
  }

  finish(): void {
    this.#pending = false;
  }

  async runExclusive(operation: () => Promise<void>): Promise<boolean> {
    if (!this.tryStart()) return false;
    try {
      await operation();
      return true;
    } finally {
      this.finish();
    }
  }
}

export interface EventLogPageState {
  /** Null means the end of the currently displayed prefix. */
  readonly pageEndSeq: number | null;
  /** A scrolled latest page grows forward from this seq until it reaches the cap. */
  readonly pageStartSeq: number | null;
  readonly following: boolean;
  /** The first row visible when follow mode was left; rows stay stable around it. */
  readonly visibleAnchorSeq: number | null;
}

export const INITIAL_EVENT_LOG_PAGE_STATE: EventLogPageState = Object.freeze({
  pageEndSeq: null,
  pageStartSeq: null,
  following: true,
  visibleAnchorSeq: null,
});

export interface EventLogPage {
  readonly rows: readonly CommittedEvent[];
  readonly resolvedPageEndSeq: number | null;
  readonly previousPageEndSeq: number | null;
  readonly nextPageEndSeq: number | null;
  readonly showEarlier: boolean;
  readonly showNewer: boolean;
  readonly isLatestPage: boolean;
}

function emptyEventLogPage(): EventLogPage {
  return {
    rows: [],
    resolvedPageEndSeq: null,
    previousPageEndSeq: null,
    nextPageEndSeq: null,
    showEarlier: false,
    showNewer: false,
    isLatestPage: true,
  };
}

function lastEventIndexAtOrBefore(
  events: readonly CommittedEvent[],
  seq: number,
): number {
  let low = 0;
  let high = events.length - 1;
  let match = -1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const event = events[middle];
    if (event === undefined) break;
    if (event.seq <= seq) {
      match = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return match;
}

function firstEventIndexAtOrAfter(
  events: readonly CommittedEvent[],
  seq: number,
): number {
  let low = 0;
  let high = events.length - 1;
  let match = events.length;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const event = events[middle];
    if (event === undefined) break;
    if (event.seq >= seq) {
      match = middle;
      high = middle - 1;
    } else {
      low = middle + 1;
    }
  }
  return match;
}

/**
 * Selects a stable, sequence-anchored event-log window. The full displayed
 * prefix remains available to replay and scene projection callers.
 */
export function selectEventLogPage(
  events: readonly CommittedEvent[],
  state: EventLogPageState,
): EventLogPage {
  const latestEvent = events.at(-1);
  if (latestEvent === undefined) return emptyEventLogPage();
  if (!state.following && state.pageStartSeq === null && state.pageEndSeq === null) {
    return emptyEventLogPage();
  }

  let startIndex: number;
  let resolvedEndIndex: number;
  if (!state.following && state.pageStartSeq !== null) {
    const anchoredStartIndex = firstEventIndexAtOrAfter(events, state.pageStartSeq);
    if (anchoredStartIndex >= events.length) {
      resolvedEndIndex = events.length - 1;
      startIndex = Math.max(0, resolvedEndIndex - EVENT_LOG_PAGE_SIZE + 1);
    } else {
      startIndex = anchoredStartIndex;
      resolvedEndIndex = Math.min(
        events.length - 1,
        startIndex + EVENT_LOG_PAGE_SIZE - 1,
      );
    }
  } else {
    const requestedEndSeq = state.following || state.pageEndSeq === null
      ? latestEvent.seq
      : Math.min(state.pageEndSeq, latestEvent.seq);
    const endIndex = lastEventIndexAtOrBefore(events, requestedEndSeq);
    resolvedEndIndex = endIndex < 0 ? 0 : endIndex;
    startIndex = Math.max(0, resolvedEndIndex - EVENT_LOG_PAGE_SIZE + 1);
  }
  const rows = events.slice(startIndex, resolvedEndIndex + 1);
  const previousPageEndSeq = events[startIndex - 1]?.seq ?? null;
  const nextPageEndSeq = resolvedEndIndex >= events.length - 1
    ? null
    : events[Math.min(events.length - 1, resolvedEndIndex + EVENT_LOG_PAGE_SIZE)]?.seq ?? null;
  const showNewer = resolvedEndIndex < events.length - 1;

  return {
    rows,
    resolvedPageEndSeq: rows.at(-1)?.seq ?? null,
    previousPageEndSeq,
    nextPageEndSeq,
    showEarlier: previousPageEndSeq !== null,
    showNewer,
    isLatestPage: !showNewer,
  };
}

function fixedEventLogPageState(pageEndSeq: number | null): EventLogPageState {
  return {
    following: false,
    pageEndSeq,
    pageStartSeq: null,
    visibleAnchorSeq: null,
  };
}

export function eventLogPageStateForEarlier(page: EventLogPage): EventLogPageState {
  return fixedEventLogPageState(page.previousPageEndSeq ?? page.resolvedPageEndSeq);
}

export function eventLogPageStateForNewer(page: EventLogPage): EventLogPageState {
  return fixedEventLogPageState(page.nextPageEndSeq ?? page.resolvedPageEndSeq);
}

export function stopEventLogFollowing(
  page: EventLogPage,
  visibleAnchorSeq: number | null,
): EventLogPageState {
  return {
    following: false,
    pageEndSeq: page.resolvedPageEndSeq,
    pageStartSeq: page.rows[0]?.seq ?? null,
    visibleAnchorSeq,
  };
}

/** Freezes exactly the rows selected when a reload starts, even when there are none. */
export function freezeEventLogPage(
  page: EventLogPage,
  visibleAnchorSeq: number | null,
): EventLogPageState {
  return {
    following: false,
    pageEndSeq: page.resolvedPageEndSeq,
    pageStartSeq: null,
    visibleAnchorSeq,
  };
}

export function eventLogPageStateAfterReload(
  current: EventLogPageState,
  succeeded: boolean,
): EventLogPageState {
  return succeeded ? INITIAL_EVENT_LOG_PAGE_STATE : current;
}

export interface EventLogReloadSnapshot {
  readonly pageState: EventLogPageState;
  readonly following: boolean;
}

export function resolveEventLogReload(
  captured: EventLogReloadSnapshot,
  succeeded: boolean,
): EventLogReloadSnapshot {
  return succeeded
    ? { pageState: INITIAL_EVENT_LOG_PAGE_STATE, following: true }
    : captured;
}

export interface PositionalEventLogPageState {
  /** Null means the last page of the current array. */
  readonly pageEndIndex: number | null;
}

export const INITIAL_POSITIONAL_EVENT_LOG_PAGE_STATE: PositionalEventLogPageState =
  Object.freeze({ pageEndIndex: null });

export interface PositionalEventLogPage {
  readonly rows: readonly CommittedEvent[];
  readonly resolvedPageEndIndex: number | null;
  readonly previousPageEndIndex: number | null;
  readonly nextPageEndIndex: number | null;
  readonly showEarlier: boolean;
  readonly showNewer: boolean;
}

export function selectPositionalEventLogPage(
  events: readonly CommittedEvent[],
  state: PositionalEventLogPageState,
): PositionalEventLogPage {
  if (events.length === 0) {
    return {
      rows: [],
      resolvedPageEndIndex: null,
      previousPageEndIndex: null,
      nextPageEndIndex: null,
      showEarlier: false,
      showNewer: false,
    };
  }
  const requestedEndIndex = state.pageEndIndex ?? events.length - 1;
  const resolvedPageEndIndex = Math.min(
    events.length - 1,
    Math.max(0, requestedEndIndex),
  );
  const startIndex = Math.max(0, resolvedPageEndIndex - EVENT_LOG_PAGE_SIZE + 1);
  const previousPageEndIndex = startIndex === 0 ? null : startIndex - 1;
  const nextPageEndIndex = resolvedPageEndIndex >= events.length - 1
    ? null
    : Math.min(events.length - 1, resolvedPageEndIndex + EVENT_LOG_PAGE_SIZE);
  return {
    rows: events.slice(startIndex, resolvedPageEndIndex + 1),
    resolvedPageEndIndex,
    previousPageEndIndex,
    nextPageEndIndex,
    showEarlier: previousPageEndIndex !== null,
    showNewer: nextPageEndIndex !== null,
  };
}

export function positionalEventLogPageStateForEarlier(
  page: PositionalEventLogPage,
): PositionalEventLogPageState {
  return {
    pageEndIndex: page.previousPageEndIndex ?? page.resolvedPageEndIndex,
  };
}

export function positionalEventLogPageStateForNewer(
  page: PositionalEventLogPage,
): PositionalEventLogPageState {
  return {
    pageEndIndex: page.nextPageEndIndex ?? page.resolvedPageEndIndex,
  };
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
  readonly stopFollowing: () => void;
  readonly resumeFollowing: () => void;
  readonly dispose: () => void;
}

export interface EventLogFollowingChange {
  readonly following: boolean;
  readonly visibleAnchorSeq: number | null;
}

export interface EventLogFollowerOptions {
  readonly onFollowingChange?: (change: EventLogFollowingChange) => void;
  readonly canResumeFollowing?: () => boolean;
}

export function firstVisibleEventSeq(log: HTMLElement): number | null {
  const rows = log.querySelectorAll<HTMLElement>(":scope > li[data-event-seq]");
  const logTop = log.getBoundingClientRect().top;
  for (const row of rows) {
    if (row.getBoundingClientRect().bottom <= logTop) continue;
    const rawSeq = row.dataset["eventSeq"];
    if (rawSeq === undefined) continue;
    const seq = Number(rawSeq);
    if (Number.isSafeInteger(seq)) return seq;
  }
  return null;
}

/**
 * Owns the event log's DOM scroll state. New rows only move the viewport while
 * following is enabled; the jump control is the explicit way to resume it.
 */
export function attachEventLogFollower(
  log: HTMLElement,
  jumpControl: HTMLButtonElement,
  options: EventLogFollowerOptions = {},
): EventLogFollower {
  let following = true;
  let lastScrollTop = log.scrollTop;

  const syncJumpControl = (): void => {
    jumpControl.hidden = following;
  };
  const notifyFollowingChange = (): void => {
    if (options.onFollowingChange === undefined) return;
    options.onFollowingChange({
      following,
      visibleAnchorSeq: following ? null : firstVisibleEventSeq(log),
    });
  };
  const setFollowing = (next: boolean): void => {
    if (following === next) return;
    following = next;
    syncJumpControl();
    notifyFollowingChange();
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
      setFollowing(false);
    } else if (!following
        && nearBottom
        && movedDown
        && (options.canResumeFollowing?.() ?? true)) {
      setFollowing(true);
      log.scrollTop = log.scrollHeight;
      lastScrollTop = log.scrollTop;
    }
    syncJumpControl();
  };
  const stopFollowing = (): void => {
    setFollowing(false);
  };
  const resumeFollowing = (): void => {
    const wasFollowing = following;
    setFollowing(true);
    log.scrollTop = log.scrollHeight;
    lastScrollTop = log.scrollTop;
    syncJumpControl();
    if (wasFollowing) notifyFollowingChange();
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
    stopFollowing,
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
