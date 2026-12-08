import { BUILT_IN_PROFILES, BUILT_IN_WORLD_CONFIG } from "@cog/engine";
import {
  AnthropicFetchClient,
  AnthropicProvider,
  DEFAULT_CALLS_PER_MINUTE,
  MAX_CALLS_PER_MINUTE,
  MIN_CALLS_PER_MINUTE,
  UsageMeter,
  estimateCost,
  type UsageTotals,
} from "@cog/provider-anthropic";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type {
  CharacterProfile,
  CommittedEvent,
  Position,
  RestoreIssue,
  SaveSnapshot,
  UsageReport,
  WorldConfig,
  WorldState,
} from "@cog/contracts";

import { ActiveProvider } from "./active-provider.js";
import {
  AMBIENT_LINE_VISIBLE_MS,
  ambientLineEventIdsForPrefix,
  sceneAmbientLinesForPrefix,
  type VisibleSceneAmbientLine,
} from "./ambient-lines.js";
import { ApiClient, HttpError } from "./api.js";
import {
  INITIAL_EVENT_LOG_PAGE_STATE,
  INITIAL_POSITIONAL_EVENT_LOG_PAGE_STATE,
  EventLogReloadLock,
  attachEventLogFollower,
  appStatus,
  cappedSpeedForProvider,
  currentActionActivityLabel,
  displayedAppStatus,
  eventLogPageStateForEarlier,
  eventLogPageStateForNewer,
  firstVisibleEventSeq,
  freezeEventLogPage,
  isObservationStartEligible,
  paidSpeedNotice,
  playbackStatusTransition,
  positionalEventLogPageStateForEarlier,
  positionalEventLogPageStateForNewer,
  presentRestoreIssue,
  providerModeControl,
  resolveEventLogReload,
  restorePlaybackEvents,
  restoreIssuesFromResponse,
  sceneUtterancesForPrefix,
  selectEventLogPage,
  selectPositionalEventLogPage,
  simulationSpeedOptions,
  stopEventLogFollowing,
  unsupportedRestoreVersionMessage,
  type EventLogFollower,
  type EventLogPage,
  type EventLogPageState,
  type ProviderKind,
} from "./app-ui.js";
import {
  BudgetGuard,
  type BudgetLimits,
  type BudgetUsage,
  type BudgetView,
} from "./budget-guard.js";
import { createKeyVault, type KeyVault } from "./key-vault.js";
import { MockProvider, type MockMode } from "./mock-provider.js";
import { PaidDispatchStore } from "./paid-dispatch-store.js";
import { PrefixPlayer, projectDisplayState, type PlayerSnapshot } from "./player.js";
import { prepareReplay, reconstructReplayInitialState } from "./replay.js";
import { BudgetReconciliationPanel, BudgetStopPanel } from "./budget-stop-panel.js";
import { EventLog, TextOnlyEventLog } from "./event-log.js";
import { ApartmentScene } from "./scene.js";
import {
  loadSceneArtForWorld,
  SceneArtValidationError,
  sceneTraceStateHash,
} from "./scene-art.js";
import {
  SimulationScheduler,
  type SchedulerStopState,
  type SimulationSpeed,
} from "./scheduler.js";
import { UsageReportQueue } from "./usage-report-queue.js";
import {
  assertWorldAssetsAvailable,
  validatedRunWorldConfig,
  validatedSnapshotWorldConfig,
} from "./world-compatibility.js";

const RUN_STORAGE = "cog.current-run";
const RESTORE_TEXT_PLAYBACK_UNAVAILABLE =
  "原檔事件格式無法使用，純文字播放不可用。";

interface SceneFixtureForTest {
  readonly simTick: number;
  readonly weather: WorldState["environment"]["weather"];
  readonly renderedPositions?: Readonly<Record<string, Position>>;
  readonly focusTargetId?: string;
  readonly focusActorId?: string;
}

interface SceneTraceHashEntry {
  readonly prefixLength: number;
  readonly seq: number;
  readonly hash: string;
}

interface RestoreNotice {
  readonly title: string;
  readonly message: string;
  readonly issues: readonly RestoreIssue[];
  readonly events: readonly CommittedEvent[] | null;
}

function traceHashesForSnapshot(
  snapshot: SaveSnapshot,
  requestedPrefixLengths?: readonly number[],
): SceneTraceHashEntry[] {
  const worldConfig = validatedSnapshotWorldConfig(snapshot);
  const art = loadSceneArtForWorld(worldConfig);
  const initial = reconstructReplayInitialState(snapshot);
  const prefixLengths = requestedPrefixLengths ?? Array.from(
    { length: snapshot.events.length + 1 },
    (_, index) => index,
  );
  return prefixLengths.map((prefixLength) => {
    if (!Number.isSafeInteger(prefixLength)
        || prefixLength < 0
        || prefixLength > snapshot.events.length) {
      throw new Error("回放生活痕跡 prefix 長度超出範圍。");
    }
    const prefix = snapshot.events.slice(0, prefixLength);
    const projection = projectDisplayState(initial, prefix);
    return {
      prefixLength,
      seq: prefix.at(-1)?.seq ?? 0,
      hash: sceneTraceStateHash(art, projection, prefix),
    };
  });
}

async function allCommittedEvents(client: ApiClient): Promise<CommittedEvent[]> {
  const events: CommittedEvent[] = [];
  let afterSeq = 0;
  while (true) {
    const page = await client.events(afterSeq, 500);
    events.push(...page.events);
    if (page.events.length < 500 || page.next_after_seq <= afterSeq) return events;
    afterSeq = page.next_after_seq;
  }
}

const EMPTY_USAGE_TOTALS: UsageTotals = {
  inputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  outputTokens: 0,
  estimatedUsd: 0,
  cacheHitRate: 0,
};

function moodLabel(value: string): string {
  const labels: Record<string, string> = {
    calm: "平靜",
    happy: "開心",
    excited: "興奮",
    tired: "疲倦",
    anxious: "焦慮",
    sad: "難過",
    irritated: "煩躁",
    angry: "生氣",
    embarrassed: "尷尬",
  };
  return labels[value] ?? value;
}

function downloadSnapshot(snapshot: SaveSnapshot): void {
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${snapshot.label || "角色觀察屋存檔"}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

const UNLIMITED_BUDGET = {
  maxCalls: Number.POSITIVE_INFINITY,
  maxTokens: Number.POSITIVE_INFINITY,
  maxUsd: Number.POSITIVE_INFINITY,
} as const;

function limitText(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString("zh-TW") : "不限";
}

function sameTimestampMap(
  left: ReadonlyMap<string, number>,
  right: ReadonlyMap<string, number>,
): boolean {
  return left.size === right.size
    && [...left].every(([eventId, shownAtMs]) => right.get(eventId) === shownAtMs);
}

function useSceneAmbientLines(
  displayedEvents: readonly CommittedEvent[],
  displayTick: number,
): readonly VisibleSceneAmbientLine[] {
  const previousPrefixIds = useRef<readonly string[]>([]);
  const [shownAtByEventId, setShownAtByEventId] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const prefixIds = displayedEvents.flatMap((event) => (
      event.tick <= displayTick ? [event.event_id] : []
    ));
    const previous = previousPrefixIds.current;
    const continuesPreviousPrefix = previous.length <= prefixIds.length
      && previous.every((eventId, index) => prefixIds[index] === eventId);
    const ambientEventIds = ambientLineEventIdsForPrefix(displayedEvents, displayTick);
    const observedAtMs = Date.now();

    setShownAtByEventId((current) => {
      const next = new Map<string, number>();
      for (const eventId of ambientEventIds) {
        const existing = continuesPreviousPrefix ? current.get(eventId) : undefined;
        next.set(eventId, existing ?? observedAtMs);
      }
      return sameTimestampMap(current, next) ? current : next;
    });
    previousPrefixIds.current = prefixIds;
    setNowMs(observedAtMs);
  }, [displayTick, displayedEvents]);

  const ambientLines = useMemo(
    () => sceneAmbientLinesForPrefix(
      displayedEvents,
      displayTick,
      shownAtByEventId,
      nowMs,
    ),
    [displayTick, displayedEvents, nowMs, shownAtByEventId],
  );

  useEffect(() => {
    const nextExpiryMs = Math.min(...ambientLines.map(
      ({ shownAtMs }) => shownAtMs + AMBIENT_LINE_VISIBLE_MS,
    ));
    if (!Number.isFinite(nextExpiryMs)) return;
    const timer = window.setTimeout(() => {
      setNowMs((current) => Math.max(Date.now(), current + 1));
    }, Math.max(1, nextExpiryMs - Date.now()));
    return () => {
      window.clearTimeout(timer);
    };
  }, [ambientLines]);

  return ambientLines;
}

export function App(): React.JSX.Element {
  const [world, setWorld] = useState<WorldState | null>(null);
  const [displaySnapshot, setDisplaySnapshot] = useState<PlayerSnapshot>(
    () => new PrefixPlayer().snapshot(),
  );
  const displayedEvents = displaySnapshot.displayed;
  const renderedPositions = displaySnapshot.renderedPositions;
  const [eventLogPageState, setEventLogPageState] = useState<EventLogPageState>(
    INITIAL_EVENT_LOG_PAGE_STATE,
  );
  const [eventLogReloading, setEventLogReloading] = useState(false);
  // True only while a reload is freezing the page; other locked actions must not block following.
  const eventLogFrozenRef = useRef(false);
  const [eventLogReloadLock] = useState(() => new EventLogReloadLock());
  const selectedEventLogPage = useMemo(
    () => selectEventLogPage(displayedEvents, eventLogPageState),
    [displayedEvents, eventLogPageState],
  );
  const [paused, setPaused] = useState(true);
  const [speed, setSpeed] = useState<SimulationSpeed>(1);
  const [mode, setMode] = useState<MockMode>("normal");
  const [status, setStatus] = useState(() => appStatus("請先載入範例。"));
  const [lockLost, setLockLost] = useState(false);
  const [needsResume, setNeedsResume] = useState(false);
  const [lastSaveId, setLastSaveId] = useState<string | null>(null);
  const [lastExport, setLastExport] = useState<SaveSnapshot | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [replayMatches, setReplayMatches] = useState<boolean | null>(null);
  const [restoreNotice, setRestoreNotice] = useState<RestoreNotice | null>(null);
  const [restoreTextPlaybackVisible, setRestoreTextPlaybackVisible] = useState(false);
  const [restoreTextPlaybackPageState, setRestoreTextPlaybackPageState] =
    useState(INITIAL_POSITIONAL_EVENT_LOG_PAGE_STATE);
  const selectedRestoreTextPlaybackPage = useMemo(
    () => selectPositionalEventLogPage(
      restoreNotice?.events ?? [],
      restoreTextPlaybackPageState,
    ),
    [restoreNotice, restoreTextPlaybackPageState],
  );
  const [providerKind, setProviderKind] = useState<ProviderKind>("mock");
  const [hasApiKey, setHasApiKey] = useState(false);
  const [keyRevision, setKeyRevision] = useState(0);
  const [schedulerStop, setSchedulerStop] = useState<SchedulerStopState | null>(null);
  const [maxCalls, setMaxCalls] = useState(Number.POSITIVE_INFINITY);
  const [maxTokens, setMaxTokens] = useState(Number.POSITIVE_INFINITY);
  const [maxUsd, setMaxUsd] = useState(Number.POSITIVE_INFINITY);
  const [callsPerMinute, setCallsPerMinute] = useState(DEFAULT_CALLS_PER_MINUTE);
  const [budgetUsage, setBudgetUsage] = useState<BudgetUsage>({ calls: 0, tokens: 0, usd: 0 });
  const [budgetView, setBudgetView] = useState<BudgetView>(
    () => new BudgetGuard({ limits: UNLIMITED_BUDGET }).view,
  );
  const [usageTotals, setUsageTotals] = useState<UsageTotals>(EMPTY_USAGE_TOTALS);
  const [activeWorldConfig, setActiveWorldConfig] = useState<WorldConfig>(BUILT_IN_WORLD_CONFIG);
  const observationStartEligible = isObservationStartEligible({
    worldLoaded: world !== null,
    replaying,
    lockLost,
    stopped: schedulerStop !== null,
    providerUsable: providerKind !== "anthropic" || hasApiKey,
  });

  const api = useRef(new ApiClient());
  const paidDispatchStore = useRef<PaidDispatchStore | null>(null);
  const mockProvider = useRef(new MockProvider());
  const keyVault = useRef<KeyVault | null>(null);
  const usageMeter = useRef(new UsageMeter());
  const anthropicProvider = useRef<AnthropicProvider | null>(null);
  const provider = useRef<ActiveProvider | null>(null);
  const budgetGuard = useRef<BudgetGuard | null>(null);
  const mockBudgetGuard = useRef<BudgetGuard | null>(null);
  const providerKindRef = useRef<ProviderKind>("mock");
  const keyRevisionRef = useRef(0);
  const stopKeyRevision = useRef(0);
  const player = useRef(new PrefixPlayer());
  const eventLogRef = useRef<HTMLOListElement | null>(null);
  const eventLogJumpRef = useRef<HTMLButtonElement | null>(null);
  const eventLogFollower = useRef<EventLogFollower | null>(null);
  const eventLogPageRef = useRef<EventLogPage>(selectedEventLogPage);
  const eventLogPageStateRef = useRef<EventLogPageState>(eventLogPageState);
  const observationStartEligibleRef = useRef(observationStartEligible);
  const scheduler = useRef<SimulationScheduler | null>(null);
  const usageReports = useRef<UsageReportQueue | null>(null);
  const versionStates = useRef(new Map<number, WorldState>());
  const replayResult = useRef<boolean | null>(null);
  eventLogPageRef.current = selectedEventLogPage;
  eventLogPageStateRef.current = eventLogPageState;
  observationStartEligibleRef.current = observationStartEligible;

  if (keyVault.current === null) keyVault.current = createKeyVault();
  if (paidDispatchStore.current === null) {
    paidDispatchStore.current = new PaidDispatchStore(localStorage);
    api.current.enablePaidDispatch();
  }
  // The real-model budget. Only Claude calls count toward it and only it is
  // reported to /usage; the mock provider has its own budget, unlimited unless
  // the player sets one (acceptance 1 runs far past 200 mock calls).
  if (budgetGuard.current === null) {
    budgetGuard.current = new BudgetGuard();
  }
  if (mockBudgetGuard.current === null) {
    mockBudgetGuard.current = new BudgetGuard({ limits: UNLIMITED_BUDGET });
  }
  if (anthropicProvider.current === null) {
    const vault = keyVault.current;
    anthropicProvider.current = new AnthropicProvider({
      client: new AnthropicFetchClient({ apiKey: () => vault.withKey((key) => key) }),
      onUsage: (entry) => {
        usageMeter.current.add(entry);
        setUsageTotals(usageMeter.current.totals);
      },
    });
  }
  if (provider.current === null) provider.current = new ActiveProvider(mockProvider.current);
  const activeProvider = provider.current;
  const activeBudgetGuard = mockBudgetGuard.current;
  if (usageReports.current === null) {
    usageReports.current = new UsageReportQueue({
      storage: localStorage,
      send: async (report, target) => { await api.current.reportUsage(report, target); },
      onSyncFailure: () => {
        const currentScheduler = scheduler.current;
        if (currentScheduler === null) {
          setStatus(appStatus("用量同步失敗，已停止供應商請求；恢復連線後再繼續。", "stop"));
        } else {
          currentScheduler.stopForUsageSyncFailure();
        }
      },
    });
  }
  const activeUsageReports = usageReports.current;

  const profiles = BUILT_IN_PROFILES as CharacterProfile[];
  const builtInWorldConfig = BUILT_IN_WORLD_CONFIG;

  const updateEventLogPageState = useCallback((next: EventLogPageState): void => {
    eventLogPageStateRef.current = next;
    setEventLogPageState(next);
  }, []);

  const resumeEventLogFollowing = useCallback((): void => {
    updateEventLogPageState(INITIAL_EVENT_LOG_PAGE_STATE);
    eventLogFollower.current?.resumeFollowing();
  }, [updateEventLogPageState]);

  const showEarlierEvents = useCallback((): void => {
    if (eventLogReloadLock.pending) return;
    eventLogFollower.current?.stopFollowing();
    updateEventLogPageState(eventLogPageStateForEarlier(eventLogPageRef.current));
  }, [eventLogReloadLock, updateEventLogPageState]);

  const showNewerEvents = useCallback((): void => {
    if (eventLogReloadLock.pending) return;
    eventLogFollower.current?.stopFollowing();
    updateEventLogPageState(eventLogPageStateForNewer(eventLogPageRef.current));
  }, [eventLogReloadLock, updateEventLogPageState]);

  const clearRestoreNotice = useCallback(() => {
    setRestoreNotice(null);
    setRestoreTextPlaybackVisible(false);
    setRestoreTextPlaybackPageState(INITIAL_POSITIONAL_EVENT_LOG_PAGE_STATE);
  }, []);

  const showRestoreNotice = useCallback((notice: RestoreNotice) => {
    setRestoreNotice(notice);
    setRestoreTextPlaybackVisible(false);
    setRestoreTextPlaybackPageState(INITIAL_POSITIONAL_EVENT_LOG_PAGE_STATE);
  }, []);

  const handleRestoreFailure = useCallback((
    error: unknown,
    snapshot: SaveSnapshot,
  ): boolean => {
    const playbackEvents = restorePlaybackEvents(snapshot.events);
    if (error instanceof HttpError && error.status === 422) {
      const issues = restoreIssuesFromResponse(error.response);
      if (issues.length > 0) {
        showRestoreNotice({
          title: "無法完整還原",
          message: playbackEvents === null
            ? `原檔缺少精確還原所需的證據；目前遊戲局未變更。${RESTORE_TEXT_PLAYBACK_UNAVAILABLE}`
            : "原檔缺少精確還原所需的證據；目前遊戲局未變更。你仍可查看原檔已提交事件的純文字內容。",
          issues,
          events: playbackEvents,
        });
        setStatus(appStatus("無法完整還原", "error"));
        return true;
      }
    }
    if (error instanceof HttpError
        && error.status === 400
        && error.code === "VERSION_UNSUPPORTED") {
      const message = unsupportedRestoreVersionMessage(snapshot);
      showRestoreNotice({
        title: "版本不支援",
        message: playbackEvents === null
          ? `${message}目前遊戲局未變更；${RESTORE_TEXT_PLAYBACK_UNAVAILABLE}`
          : `${message}目前遊戲局未變更；原檔已提交事件仍可用純文字查看。`,
        issues: [],
        events: playbackEvents,
      });
      setStatus(appStatus(message, "error"));
      return true;
    }
    if (error instanceof SceneArtValidationError) {
      showRestoreNotice({
        title: "場景美術資料無法載入",
        message: playbackEvents === null
          ? `${error.message}。目前遊戲局未變更；${RESTORE_TEXT_PLAYBACK_UNAVAILABLE}`
          : `${error.message}。目前遊戲局未變更；原檔已提交事件仍可用純文字查看。`,
        issues: [],
        events: playbackEvents,
      });
      setStatus(appStatus(error.message, "error"));
      return true;
    }
    return false;
  }, [showRestoreNotice]);

  const queueUsageReport = useCallback(() => {
    if (providerKindRef.current !== "anthropic") return;
    const runId = api.current.runId;
    if (runId === null) return;
    const lockEpoch = api.current.lockEpoch;
    const totals = usageMeter.current.totals;
    const report = {
      calls: budgetGuard.current?.usage.calls ?? 0,
      input_tokens: totals.inputTokens,
      output_tokens: totals.outputTokens,
      cache_read_input_tokens: totals.cacheReadInputTokens,
      cache_write_input_tokens: totals.cacheCreationInputTokens,
    };
    activeUsageReports.queue(report, { runId, lockEpoch });
  }, [activeUsageReports]);

  const resetClaudeBudgetUsage = (usage: Partial<BudgetUsage> = {}): void => {
    if (scheduler.current?.budgetGuard === budgetGuard.current) {
      scheduler.current?.resetBudgetUsage(usage);
    } else {
      budgetGuard.current?.resetUsage(usage);
    }
  };

  const restoreRunUsage = useCallback((report: UsageReport) => {
    const restoredTokens = {
      inputTokens: report.input_tokens,
      outputTokens: report.output_tokens,
      cacheReadInputTokens: report.cache_read_input_tokens ?? 0,
      cacheCreationInputTokens: report.cache_write_input_tokens ?? 0,
    };
    const restoredUsd = estimateCost("claude-haiku-5-5", restoredTokens);
    const meter = new UsageMeter();
    meter.add({
      model: "restored-usage",
      importance: "routine",
      latencyMs: 0,
      actorId: "restored-usage",
      ...restoredTokens,
      estimatedUsd: restoredUsd,
    });
    usageMeter.current = meter;
    setUsageTotals(meter.totals);
    resetClaudeBudgetUsage({
      calls: report.calls,
      tokens: report.input_tokens
        + report.output_tokens
        + (report.cache_read_input_tokens ?? 0)
        + (report.cache_write_input_tokens ?? 0),
      usd: restoredUsd,
    });
  }, []);

  const resetRunUsage = useCallback(() => {
    const runId = api.current.runId;
    if (runId !== null) activeUsageReports.discard(runId);
    usageMeter.current = new UsageMeter();
    setUsageTotals(EMPTY_USAGE_TOTALS);
    resetClaudeBudgetUsage();
    mockBudgetGuard.current?.resetUsage();
    if (scheduler.current?.budgetGuard === mockBudgetGuard.current) scheduler.current?.resetBudgetUsage();
    if (scheduler.current?.stopState?.reason.startsWith("budget_") === true) {
      scheduler.current.clearStop();
    }
  }, [activeUsageReports]);

  const syncDebug = useCallback(() => {
    if (!import.meta.env.DEV) return;
    const replayComparisons = window.__cog?.replayComparisons ?? [];
    const debugSurface = {
      get providerRequestCount() { return mockProvider.current.requestCount; },
      get schedulerErrorResponseCount() { return scheduler.current?.errorResponseCount ?? 0; },
      replayHashMatches: replayMatches,
      replayComparisons,
      get replayAnimationRunning() { return replaying && player.current.isAnimating; },
      get renderedPositions() {
        return Object.fromEntries(
          Object.entries(player.current.snapshot().renderedPositions)
            .map(([id, position]) => [id, { ...position }]),
        );
      },
      get currentRunId() { return api.current.runId; },
      get runLockEpoch() { return api.current.lockEpoch; },
      get displayedEvents() { return [...player.current.snapshot().displayed]; },
      get displayTick() { return player.current.snapshot().displayTick; },
      get idle() {
        return (scheduler.current?.idle ?? true) && !player.current.isAnimating;
      },
      lastExport,
      advanceForTest: async (ticks: number) => {
        const current = scheduler.current;
        if (current === null) return;
        const wasPaused = current.paused;
        if (wasPaused) current.start();
        let remaining = ticks;
        while (remaining > 0) {
          const chunk = Math.min(240, remaining);
          await current.tickNow(chunk);
          await current.flush();
          remaining -= chunk;
        }
        player.current.playAvailable();
        const played = player.current.snapshot();
        setDisplaySnapshot(played);
        if (wasPaused) current.pause();
      },
      flushDecisions: async () => { await scheduler.current?.flush(); },
      traceHashesForTest: (
        snapshot: SaveSnapshot,
        prefixLengths?: readonly number[],
      ) => traceHashesForSnapshot(snapshot, prefixLengths),
      setSceneFixtureForTest: (fixture: SceneFixtureForTest) => {
        player.current.pause();
        const current = player.current.snapshot();
        const renderedPositions = {
          ...current.renderedPositions,
          ...fixture.renderedPositions,
        };
        const focusActorId = fixture.focusActorId ?? Object.keys(renderedPositions)[0] ?? null;
        const focusPosition = focusActorId === null
          ? undefined
          : renderedPositions[focusActorId];
        const previous = current.displayed.at(-1);
        const focusEvent: CommittedEvent | undefined = fixture.focusTargetId === undefined
          ? undefined
          : {
              event_id: `evt_mapfixture_${fixture.simTick}_${fixture.focusTargetId}`,
              run_id: previous?.run_id ?? api.current.runId ?? "run_mapfixture",
              seq: (previous?.seq ?? 0) + 1,
              state_version: previous?.state_version ?? 0,
              tick: fixture.simTick,
              type: "action_started",
              actor_id: focusActorId,
              payload: {
                action_type: "move_to",
                target_id: fixture.focusTargetId,
                ...(focusPosition === undefined ? {} : {
                  path: [{ ...focusPosition }],
                  end_tick: fixture.simTick,
                }),
              },
              source: "system",
              decision_id: null,
              proposal_id: null,
              cause_event_ids: [],
              perceived_by: [],
              log_text: "",
            };
        setDisplaySnapshot({
          ...current,
          simTick: fixture.simTick,
          displayTick: fixture.simTick,
          renderedPositions,
          environment: { weather: fixture.weather },
          displayed: focusEvent === undefined
            ? current.displayed
            : [...current.displayed, focusEvent],
        });
      },
    };
    window.__cog = debugSurface;
  }, [lastExport, replayMatches, replaying]);

  const captureState = useCallback(async () => {
    if (api.current.runId === null) return;
    try {
      const next = await api.current.state();
      setWorld(next);
      versionStates.current.set(next.state_version, next);
    } catch {
      // A later scheduler response will refresh this read-only mirror.
    }
  }, []);

  const queueEvents = useCallback(async (events: readonly CommittedEvent[]) => {
    player.current.enqueue(events);
    await captureState();
  }, [captureState]);

  useEffect(() => {
    const instance = new SimulationScheduler(api.current, activeProvider, {
      onAdvance: async (events) => { await queueEvents(events); },
      onCommit: async (result) => { await queueEvents(result.events); },
      onPauseChange: (isPaused) => {
        if (isPaused) player.current.pause();
        else player.current.resume();
        setPaused(isPaused);
      },
      onRunLocked: () => {
        setLockLost(true);
        setStatus(appStatus("另一個分頁已接手", "error"));
      },
      onError: (message) => { setStatus(appStatus(message, "error")); },
      onStopChange: (stop) => {
        setSchedulerStop(stop);
        if (stop !== null) {
          if (stop.reason === "auth") {
            stopKeyRevision.current = keyRevisionRef.current;
          }
        }
      },
      onBudgetChange: (usage, view) => {
        setBudgetUsage(usage);
        setBudgetView(view);
        setMaxCalls(view.limits.maxCalls);
        setMaxTokens(view.limits.maxTokens);
        setMaxUsd(view.limits.maxUsd);
        if (!view.authoritative) queueUsageReport();
      },
      beforeProviderRequest: async () => {
        if (providerKindRef.current !== "anthropic") return true;
        const runId = api.current.runId;
        return runId === null || await activeUsageReports.flush(runId);
      },
    }, {
      budgetGuard: activeBudgetGuard,
      canStart: () => observationStartEligibleRef.current,
      ...(paidDispatchStore.current === null
        ? {}
        : { paidDispatchStore: paidDispatchStore.current }),
    });
    scheduler.current = instance;
    return () => {
      instance.stop();
    };
  }, [activeBudgetGuard, activeProvider, activeUsageReports, queueEvents, queueUsageReport]);

  const finishReplay = useCallback(() => {
    player.current.pause();
    setReplaying(false);
    setStatus(appStatus(
      replayResult.current === true
        ? "回放完成，所有狀態雜湊都一致。"
        : "回放偵測到狀態雜湊不一致。",
      replayResult.current === true ? "info" : "error",
    ));
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      if (paused && !replaying) return;
      const event = player.current.playNext();
      if (event === null) {
        if (replaying) finishReplay();
        return;
      }
      const snapshot = player.current.snapshot();
      setDisplaySnapshot(snapshot);
      syncDebug();
      if (replaying && !player.current.isAnimating) finishReplay();
    }, Math.max(16, 120 / speed));
    return () => { clearInterval(timer); };
  }, [finishReplay, paused, replaying, speed, syncDebug]);

  useEffect(() => {
    mockProvider.current.mode = mode;
    syncDebug();
  }, [mode, syncDebug]);

  const configureProvider = useCallback((next: ProviderKind): void => {
    activeProvider.select(next === "anthropic"
      ? anthropicProvider.current as AnthropicProvider
      : mockProvider.current);
    providerKindRef.current = next;
    setProviderKind(next);
    setSpeed((current) => cappedSpeedForProvider(next, current));
    const guard = next === "anthropic" ? budgetGuard.current : mockBudgetGuard.current;
    if (guard !== null) {
      scheduler.current?.setBudgetGuard(guard);
      setMaxCalls(guard.limits.maxCalls);
      setMaxTokens(guard.limits.maxTokens);
      setMaxUsd(guard.limits.maxUsd);
      setBudgetUsage(guard.usage);
      setBudgetView(guard.view);
    }
    scheduler.current?.pause();
  }, [activeProvider]);

  useEffect(() => {
    configureProvider(providerKind);
  }, [configureProvider, providerKind]);

  useEffect(() => {
    scheduler.current?.setSpeed(speed);
  }, [speed]);

  useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState !== "hidden") return;
      scheduler.current?.pause();
      setNeedsResume(true);
      setStatus(appStatus("分頁進入背景，已自動暫停。"));
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => { document.removeEventListener("visibilitychange", onVisibility); };
  }, []);

  // Re-attach to the stored run exactly once per page load. syncDebug changes identity whenever lastExport or
  // replayMatches change; without this guard every save and replay silently re-attached and reset the player.
  const attachedOnMount = useRef(false);
  useEffect(() => {
    if (attachedOnMount.current) return;
    attachedOnMount.current = true;
    const stored = localStorage.getItem(RUN_STORAGE);
    if (stored === null) return;
    void (async () => {
      try {
        const summary = await api.current.attach(stored);
        const events = await allCommittedEvents(api.current);
        let attachedWorldConfig: WorldConfig;
        try {
          attachedWorldConfig = validatedRunWorldConfig(summary);
        } catch (error) {
          if (!(error instanceof SceneArtValidationError)) throw error;
          showRestoreNotice({
            title: "場景美術資料無法載入",
            message: `${error.message}。這一局的歷史文字仍可查看，但不能載入場景或繼續遊玩。`,
            issues: [],
            events,
          });
          setStatus(appStatus(error.message, "error"));
          return;
        }
        const restoredUsage = activeUsageReports.restore(
          { runId: summary.run_id, lockEpoch: api.current.lockEpoch },
          summary.usage,
        );
        restoreRunUsage(restoredUsage);
        // Contract 1.1 keeps scheduler_mode optional for older paid runs; only an
        // explicit mock value selects the mock ledger.
        if (summary.scheduler_mode !== "mock" && budgetGuard.current !== null) {
          activeProvider.select(anthropicProvider.current as AnthropicProvider);
          providerKindRef.current = "anthropic";
          setProviderKind("anthropic");
          scheduler.current?.setBudgetGuard(budgetGuard.current);
          scheduler.current?.applyAuthoritativeBudget(summary.budget);
          await scheduler.current?.synchronizePaidBudget(summary.run_id);
        }
        clearRestoreNotice();
        setActiveWorldConfig(attachedWorldConfig);
        setWorld(summary.state);
        versionStates.current.set(summary.state.state_version, summary.state);
        player.current.restoreCheckpoint(summary.state, events);
        const snapshot = player.current.snapshot();
        setDisplaySnapshot(snapshot);
        setStatus(appStatus("已接續上次的遊戲局。"));
        syncDebug();
      } catch (error) {
          localStorage.removeItem(RUN_STORAGE);
          if (error instanceof HttpError && error.code === "RUN_LOCKED") {
            setLockLost(true);
            setStatus(appStatus("另一個分頁已接手", "error"));
          } else {
            setStatus(appStatus(
              error instanceof Error ? error.message : "接續上次的遊戲局失敗。",
              "error",
            ));
        }
      }
    })();
  }, [
    activeUsageReports,
    clearRestoreNotice,
    restoreRunUsage,
    showRestoreNotice,
    syncDebug,
  ]);

  useEffect(() => { syncDebug(); }, [displayedEvents, renderedPositions, syncDebug]);

  const loadExample = useCallback(async (requestedProvider?: ProviderKind) => {
    await eventLogReloadLock.runExclusive(async () => {
      clearRestoreNotice();
      const selectedProvider = requestedProvider ?? providerKindRef.current;
      try {
        assertWorldAssetsAvailable(builtInWorldConfig);
        scheduler.current?.pause();
        const created = await api.current.createRun(builtInWorldConfig, profiles, {
          scheduler_mode: selectedProvider === "anthropic" ? "paid" : "mock",
        });
        configureProvider(selectedProvider);
        resetRunUsage();
        if (selectedProvider === "anthropic") {
          const configured = budgetGuard.current?.limits;
          if (configured !== undefined) {
            const response = await api.current.setBudgetLimits(configured);
            scheduler.current?.applyAuthoritativeBudget(response);
          }
          await scheduler.current?.synchronizePaidBudget(created.run_id);
        }
        localStorage.setItem(RUN_STORAGE, created.run_id);
        versionStates.current.clear();
        versionStates.current.set(created.state.state_version, created.state);
        player.current.reset(created.state);
        player.current.enqueue(created.events);
        setDisplaySnapshot(player.current.snapshot());
        setActiveWorldConfig(builtInWorldConfig);
        setWorld(created.state);
        setLockLost(false);
        setLastSaveId(null);
        setLastExport(null);
        replayResult.current = null;
        setReplayMatches(null);
        if (import.meta.env.DEV && window.__cog !== undefined) {
          window.__cog.replayComparisons = [];
        }
        resumeEventLogFollowing();
        setStatus(appStatus("範例已載入，可以開始觀察。"));
        syncDebug();
      } catch (error) {
        setStatus(appStatus(error instanceof Error ? error.message : "載入範例失敗。", "error"));
      }
    });
  }, [
    builtInWorldConfig,
    clearRestoreNotice,
    configureProvider,
    eventLogReloadLock,
    profiles,
    resetRunUsage,
    resumeEventLogFollowing,
    syncDebug,
  ]);

  const save = useCallback(async () => {
    if (api.current.runId === null) return;
    try {
      const saveId = await api.current.save("公寓觀察存檔");
      const snapshot = await api.current.exportSave(saveId);
      setLastSaveId(saveId);
      setLastExport(snapshot);
      versionStates.current.set(snapshot.state.state_version, snapshot.state);
      setStatus(appStatus("已儲存目前進度。"));
    } catch (error) {
      setStatus(appStatus(error instanceof Error ? error.message : "儲存失敗。", "error"));
    }
  }, []);

  const load = useCallback(async () => {
    if (lastSaveId === null) {
      setStatus(appStatus("目前沒有可讀取的存檔。", "warning"));
      return;
    }
    await eventLogReloadLock.runExclusive(async () => {
      clearRestoreNotice();
      const capturedReload = {
        pageState: eventLogPageStateRef.current,
        following: eventLogFollower.current?.isFollowing()
          ?? eventLogPageStateRef.current.following,
      };
      const visibleAnchorSeq = eventLogRef.current === null
        ? capturedReload.pageState.visibleAnchorSeq
        : firstVisibleEventSeq(eventLogRef.current);
      const frozenPageState = freezeEventLogPage(
        eventLogPageRef.current,
        visibleAnchorSeq,
      );
      eventLogFrozenRef.current = true;
      setEventLogReloading(true);
      eventLogFollower.current?.stopFollowing();
      updateEventLogPageState(frozenPageState);
      let snapshot: SaveSnapshot | null = null;
      let succeeded = false;
      try {
        snapshot = await api.current.exportSave(lastSaveId);
        const loadedWorldConfig = validatedSnapshotWorldConfig(snapshot);
        await api.current.load(lastSaveId);
        if (providerKindRef.current === "anthropic" && api.current.runId !== null) {
          await scheduler.current?.synchronizePaidBudget(api.current.runId);
        }
        scheduler.current?.pause();
        player.current.restoreCheckpoint(snapshot.state, snapshot.events);
        player.current.pause();
        const played = player.current.snapshot();
        setDisplaySnapshot(played);
        setActiveWorldConfig(loadedWorldConfig);
        setWorld(snapshot.state);
        succeeded = true;
        setStatus(appStatus("已讀取存檔。"));
      } catch (error) {
        if (snapshot !== null && handleRestoreFailure(error, snapshot)) return;
        setStatus(appStatus(error instanceof Error ? error.message : "讀取失敗。", "error"));
      } finally {
        const resolvedReload = resolveEventLogReload(capturedReload, succeeded);
        updateEventLogPageState(resolvedReload.pageState);
        if (resolvedReload.following) {
          eventLogFollower.current?.resumeFollowing();
        } else {
          eventLogFollower.current?.stopFollowing();
        }
        eventLogFrozenRef.current = false;
        setEventLogReloading(false);
      }
    });
  }, [
    clearRestoreNotice,
    eventLogReloadLock,
    handleRestoreFailure,
    lastSaveId,
    updateEventLogPageState,
  ]);

  const replay = useCallback(async () => {
    if (eventLogReloadLock.pending) return;
    if (lastExport === null) {
      setStatus(appStatus("請先儲存或匯入一份存檔。", "warning"));
      return;
    }
    scheduler.current?.pause();
    setReplaying(true);
    setReplayMatches(null);
    replayResult.current = null;
    setStatus(appStatus("正在驗證回放狀態雜湊。"));
    let base: WorldState;
    try {
      base = reconstructReplayInitialState(lastExport);
    } catch (error) {
      setReplaying(false);
      setStatus(appStatus(
        error instanceof Error ? error.message : "無法從頭回放這份存檔。",
        "error",
      ));
      return;
    }
    const prepared = prepareReplay(lastExport, base, versionStates.current);
    replayResult.current = prepared.matches;
    setReplayMatches(prepared.matches);
    if (import.meta.env.DEV && window.__cog !== undefined) {
      window.__cog.replayComparisons = [...prepared.comparisons];
    }
    player.current.reset(base);
    player.current.enqueue(prepared.displayed);
    player.current.resume();
    const replayStart = player.current.snapshot();
    setDisplaySnapshot(replayStart);
    resumeEventLogFollowing();
    setStatus(appStatus(
      prepared.matches
        ? "雜湊驗證完成，正從第一個事件依序回放。"
        : "回放偵測到狀態雜湊不一致。",
      prepared.matches ? "info" : "error",
    ));
    if (!player.current.isAnimating) finishReplay();
  }, [eventLogReloadLock, finishReplay, lastExport, resumeEventLogFollowing]);

  const skipReplay = useCallback(() => {
    if (!replaying) return;
    player.current.resume();
    player.current.playAvailable();
    const played = player.current.snapshot();
    setDisplaySnapshot(played);
    finishReplay();
  }, [finishReplay, replaying]);

  const importFile = useCallback(async (file: File) => {
    await eventLogReloadLock.runExclusive(async () => {
      clearRestoreNotice();
      let snapshot: SaveSnapshot | null = null;
      try {
        snapshot = JSON.parse(await file.text()) as SaveSnapshot;
        const importedWorldConfig = validatedSnapshotWorldConfig(snapshot);
        const imported = await api.current.importSave(snapshot);
        resetRunUsage();
        // Portable import creates an independent paid run by contract.
        if (budgetGuard.current !== null) {
          activeProvider.select(anthropicProvider.current as AnthropicProvider);
          providerKindRef.current = "anthropic";
          setProviderKind("anthropic");
          scheduler.current?.setBudgetGuard(budgetGuard.current);
          await scheduler.current?.synchronizePaidBudget(imported.run_id);
        }
        localStorage.setItem(RUN_STORAGE, imported.run_id);
        player.current.restoreCheckpoint(snapshot.state, snapshot.events);
        setActiveWorldConfig(importedWorldConfig);
        setWorld(snapshot.state);
        setDisplaySnapshot(player.current.snapshot());
        setLastSaveId(imported.save_id);
        setLastExport(snapshot);
        resumeEventLogFollowing();
        setStatus(appStatus("存檔已匯入成新的遊戲局。"));
      } catch (error) {
        if (snapshot !== null && handleRestoreFailure(error, snapshot)) return;
        setStatus(appStatus(error instanceof Error ? error.message : "匯入失敗。", "error"));
      }
    });
  }, [
    activeProvider,
    clearRestoreNotice,
    eventLogReloadLock,
    handleRestoreFailure,
    resetRunUsage,
    resumeEventLogFollowing,
  ]);

  const profileMap = useMemo(
    () => new Map(profiles.map((profile) => [profile.character_id, profile])),
    [profiles],
  );
  const lastFallbackByActor = useMemo(() => {
    const result = new Set<string>();
    for (const event of displayedEvents) {
      if (event.actor_id !== null && event.source === "fallback") result.add(event.actor_id);
      if (event.actor_id !== null && event.source === "model") result.delete(event.actor_id);
    }
    return result;
  }, [displayedEvents]);
  const sceneUtterances = useMemo(
    () => sceneUtterancesForPrefix(displayedEvents, displaySnapshot.displayTick),
    [displaySnapshot.displayTick, displayedEvents],
  );
  const sceneAmbientLines = useSceneAmbientLines(
    displayedEvents,
    displaySnapshot.displayTick,
  );
  const latestRenderedEventId = selectedEventLogPage.rows.at(-1)?.event_id;
  useLayoutEffect(() => {
    const log = eventLogRef.current;
    const jumpControl = eventLogJumpRef.current;
    if (log === null || jumpControl === null) return;
    const follower = attachEventLogFollower(log, jumpControl, {
      canResumeFollowing: () => eventLogPageRef.current.isLatestPage
        && !eventLogFrozenRef.current,
      onFollowingChange: ({ following, visibleAnchorSeq }) => {
        if (eventLogFrozenRef.current) return;
        updateEventLogPageState(following
          ? INITIAL_EVENT_LOG_PAGE_STATE
          : stopEventLogFollowing(eventLogPageRef.current, visibleAnchorSeq));
      },
    });
    eventLogFollower.current = follower;
    follower.followNewEvents();
    return () => {
      follower.dispose();
      if (eventLogFollower.current === follower) eventLogFollower.current = null;
    };
  }, [eventLogReloadLock, updateEventLogPageState]);
  useLayoutEffect(() => {
    if (eventLogFrozenRef.current) return;
    eventLogFollower.current?.followNewEvents();
  }, [eventLogReloadLock, latestRenderedEventId]);
  const updateBudgetLimit = async (
    dimension: keyof BudgetLimits,
    rawValue: number,
  ): Promise<void> => {
    // A cleared paid field keeps the player's existing server value. Zero remains an explicit hard stop.
    if (Number.isNaN(rawValue) && providerKind === "anthropic") return;
    const value = Number.isNaN(rawValue) ? Number.POSITIVE_INFINITY : Math.max(0, rawValue);
    const normalized = dimension === "maxUsd" || !Number.isFinite(value) ? value : Math.floor(value);
    if (providerKind === "anthropic" && api.current.runId !== null) {
      const current = budgetGuard.current?.limits ?? { maxCalls, maxTokens, maxUsd };
      const next = { ...current, [dimension]: normalized };
      try {
        const response = await api.current.setBudgetLimits(next);
        scheduler.current?.applyAuthoritativeBudget(response);
      } catch (error) {
        setStatus(appStatus(
          error instanceof Error ? error.message : "更新預算上限失敗。",
          "error",
        ));
      }
      return;
    }
    scheduler.current?.updateBudgetLimits({ [dimension]: normalized });
  };

  const stopCanBeCleared = schedulerStop === null
    || (schedulerStop.reason === "auth"
      ? providerKind === "mock" || (hasApiKey && keyRevision > stopKeyRevision.current)
      : schedulerStop.reason === "budget_calls"
        ? maxCalls > budgetUsage.calls
        : schedulerStop.reason === "budget_tokens"
          ? maxTokens > budgetUsage.tokens
        : schedulerStop.reason === "budget_usd"
          ? maxUsd > budgetUsage.usd
          : schedulerStop.reason === "budget_hard_stop"
            ? !budgetView.hardStopped
            : true);

  const clearSchedulerStop = async (): Promise<void> => {
    if (!stopCanBeCleared) {
      setStatus(appStatus(
        schedulerStop?.reason === "auth"
          ? "請先更正 Claude API 金鑰，再解除停止。"
          : "請先提高已用完的預算上限，再解除停止。",
        "warning",
      ));
      return;
    }
    const currentScheduler = scheduler.current;
    if (currentScheduler === null) return;
    try {
      if (providerKind === "anthropic"
        && budgetView.authoritative
        && budgetView.awaitingResume) {
        await currentScheduler.resumeBudget();
      } else {
        currentScheduler.clearStop();
      }
    } catch (error) {
      setStatus(appStatus(
        error instanceof Error ? error.message : "伺服器拒絕恢復預算。",
        "warning",
      ));
      return;
    }
    const remainingStop = currentScheduler.stopState;
    setStatus(appStatus(
      remainingStop === null
        ? "已解除停止；按「開始」後繼續。"
        : remainingStop.message,
      remainingStop === null ? "info" : "stop",
    ));
  };

  const confirmBudgetReconciliation = async (): Promise<void> => {
    const currentScheduler = scheduler.current;
    if (currentScheduler === null) return;
    try {
      await currentScheduler.confirmBudgetReconciliation();
      setStatus(appStatus("已確認舊紀錄，預算帳本可繼續使用。", "info"));
    } catch (error) {
      setStatus(appStatus(
        error instanceof Error ? error.message : "伺服器拒絕確認預算帳本。",
        "warning",
      ));
    }
  };
  const startObservation = (): boolean => {
    if (!observationStartEligible) return false;
    const currentScheduler = scheduler.current;
    if (currentScheduler === null) return false;
    currentScheduler.start();
    setStatus((current) => playbackStatusTransition(current, currentScheduler.paused));
    return !currentScheduler.paused;
  };
  const pauseObservation = (): void => {
    const currentScheduler = scheduler.current;
    if (currentScheduler === null) return;
    currentScheduler.pause();
    setStatus((current) => playbackStatusTransition(current, currentScheduler.paused));
  };
  const displayedStatus = displayedAppStatus(status, {
    paused,
    lockLost,
    stopMessage: schedulerStop?.message ?? null,
    budgetUsage,
    budgetLimits: { maxCalls, maxTokens, maxUsd },
  });
  const budgetLimitLabels: Record<"calls" | "usd" | "tokens", string> = {
    calls: "呼叫次數",
    usd: "美元",
    tokens: "token",
  };
  const controlBudgetNotice = providerKind !== "anthropic"
    ? null
    : budgetView.hardStopped
      ? {
          tone: "stop" as const,
          text: `額度已耗盡：${budgetView.exhaustedLimits.map((entry) => budgetLimitLabels[entry]).join("、")}。世界時鐘已凍結；儲存與回放仍可使用。`,
        }
      : schedulerStop?.reason === "budget_insufficient_balance"
        ? {
            tone: "warning" as const,
            text: "可用餘額不足：目前餘額無法涵蓋下一次請求的最高可能費用。",
          }
        : budgetView.pendingSettlementCount > 0
          ? {
              tone: "warning" as const,
              text: `待結算：${budgetView.pendingSettlementCount} 筆請求仍保留最高可能金額，重新整理後會繼續補送結算。`,
            }
          : budgetView.waitingForSettlement
            ? {
                tone: "warning" as const,
                text: "等待結算：在途預留暫時占滿可用餘額，尚未判定為額度已耗盡。",
              }
            : budgetView.warningLimits.length > 0
              ? {
                  tone: "warning" as const,
                  text: `預算已達八成警告。剩餘呼叫 ${budgetView.available.calls} 次；剩餘美元 US$${budgetView.available.usd.toFixed(4)}。美元已結算 US$${budgetView.settledUsd.toFixed(4)}，預留 US$${budgetView.reservedUsd.toFixed(4)}。`,
                }
              : null;
  const providerControl = providerModeControl(
    providerKind,
    world !== null && api.current.runId !== null,
  );
  const speedOptions = simulationSpeedOptions(providerKind, speed);
  const speedNotice = paidSpeedNotice(providerKind);

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <h1>角色觀察屋</h1>
          <p>看三位室友在雨夜公寓裡自行生活與交談。</p>
        </div>
        <output
          className={displayedStatus.tone === "error" || displayedStatus.tone === "stop"
            ? "status status-error"
            : "status"}
          aria-live="polite"
        >{displayedStatus.text}</output>
      </header>

      <section className="control-bar" aria-label="播放控制">
        <button
          type="button"
          onClick={startObservation}
          disabled={!observationStartEligible}
        >開始</button>
        <button type="button" onClick={pauseObservation} disabled={world === null}>暫停</button>
        <button
          type="button"
          onClick={() => scheduler.current?.step()}
          disabled={!observationStartEligible}
        >單步</button>
        {speedOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            className={option.selected ? "selected" : ""}
            aria-pressed={option.selected}
            disabled={option.disabled}
            onClick={() => setSpeed(option.value)}
          >
            速度 {option.value}×
          </button>
        ))}
        {speedNotice !== null && <span>{speedNotice}</span>}
        {needsResume && (
          <button
            type="button"
            disabled={!observationStartEligible}
            onClick={() => {
              if (startObservation()) setNeedsResume(false);
            }}
          >繼續</button>
        )}
      </section>
      {controlBudgetNotice !== null && (
        <output
          className={`status budget-control-status${controlBudgetNotice.tone === "stop"
            ? " status-error"
            : " status-warning"}`}
          aria-live="polite"
        >{controlBudgetNotice.text}</output>
      )}

      <div className="workspace">
        <section className="scene-panel">
          <h2>公寓現況</h2>
          {world === null ? (
            <div className="empty-scene">載入範例後，角色會出現在這裡。</div>
          ) : (
            <ApartmentScene
              worldConfig={activeWorldConfig}
              profiles={profiles}
              projection={displaySnapshot}
              eventPrefix={displayedEvents}
              paused={paused && !replaying}
              utterances={sceneUtterances}
              ambientLines={sceneAmbientLines}
              {...(displayedEvents.at(-1) === undefined
                ? {}
                : { focusEvent: displayedEvents.at(-1) as CommittedEvent })}
            />
          )}
        </section>

        <aside className="side-panel">
          <section>
            <h2>角色狀態</h2>
            {world?.characters.map((character) => (
              <article className="character-state" key={character.character_id}>
                <h3>
                  {profileMap.get(character.character_id)?.name ?? character.character_id}
                  {lastFallbackByActor.has(character.character_id) && (
                    <span className="fallback-marker" title="上一次行動由規則備援決定">規則備援</span>
                  )}
                </h3>
                <dl>
                  <div><dt>位置</dt><dd>{character.position.x}, {character.position.y}</dd></div>
                  <div><dt>目前行動</dt><dd>{currentActionActivityLabel(
                    character.current_action,
                    activeWorldConfig,
                  )}</dd></div>
                  <div><dt>心情</dt><dd>{moodLabel(character.mood.label)}</dd></div>
                  <div><dt>需求</dt><dd>飢餓 {character.needs.hunger}／精力 {character.needs.energy}／社交 {character.needs.social}／娛樂 {character.needs.fun}</dd></div>
                  <div><dt>目前打算</dt><dd>{character.short_term_intent?.text ?? "尚無"}</dd></div>
                  <div><dt>關係</dt><dd>{world.relationships
                    .filter((relationship) => relationship.from_id === character.character_id)
                    .map((relationship) => `${profileMap.get(relationship.to_id)?.name ?? relationship.to_id}：好感 ${relationship.affinity}、信任 ${relationship.trust}`)
                    .join("；") || "尚無"}</dd></div>
                </dl>
              </article>
            ))}
          </section>
        </aside>
      </div>

      <div className="lower-grid">
        <section className="event-panel">
          <h2>事件紀錄</h2>
          <EventLog
            page={selectedEventLogPage}
            onShowEarlier={showEarlierEvents}
            onShowNewer={showNewerEvents}
            logRef={eventLogRef}
            jumpRef={eventLogJumpRef}
            pagingDisabled={eventLogReloading}
          />
        </section>

        <aside className="tools-panel">
          <section>
            <h2>存檔與回放</h2>
            <div className="button-row">
              <button type="button" onClick={() => { void save(); }} disabled={world === null}>儲存</button>
              <button
                type="button"
                onClick={() => { void load(); }}
                disabled={lastSaveId === null || eventLogReloading}
              >讀檔</button>
              <button type="button" onClick={() => {
                if (lastExport !== null) downloadSnapshot(lastExport);
              }} disabled={lastExport === null}>匯出</button>
              <label className="file-button">
                匯入
                <input
                  type="file"
                  accept="application/json"
                  disabled={eventLogReloading}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file !== undefined) void importFile(file);
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => { void replay(); }}
                disabled={lastExport === null || replaying || eventLogReloading}
              >從頭回放</button>
              {replaying && <button type="button" onClick={skipReplay}>跳到結尾</button>}
            </div>
            {replayMatches === false && <p className="mismatch">回放錯誤：狀態雜湊不一致。</p>}
            {restoreNotice !== null && (
              <div
                className="restore-diagnostics"
                role="region"
                aria-labelledby="restore-diagnostics-title"
              >
                <h3 id="restore-diagnostics-title">{restoreNotice.title}</h3>
                <p>{restoreNotice.message}</p>
                {restoreNotice.issues.length > 0 && (
                  <ol className="restore-issue-list">
                    {restoreNotice.issues.map((issue, index) => {
                      const presentation = presentRestoreIssue(issue);
                      return (
                        <li key={`${issue.code}-${issue.event_id ?? issue.actor_id ?? index}`}>
                          <p className="restore-issue-heading">
                            <strong>{presentation.label}</strong>{" "}
                            <code>{presentation.code}</code>
                          </p>
                          <p>{presentation.location}</p>
                          <p>說明：{presentation.detail}</p>
                        </li>
                      );
                    })}
                  </ol>
                )}
                {restoreNotice.events === null ? null : (
                  <>
                    <button
                      type="button"
                      aria-expanded={restoreTextPlaybackVisible}
                      aria-controls="restore-text-playback"
                      onClick={() => setRestoreTextPlaybackVisible((visible) => !visible)}
                    >
                      {restoreTextPlaybackVisible ? "關閉純文字播放" : "開啟純文字播放"}
                    </button>
                    {restoreTextPlaybackVisible && (
                      <div id="restore-text-playback" className="restore-text-playback">
                        <h3>原檔事件（純文字）</h3>
                        {restoreNotice.events.length === 0 ? (
                          <p>原檔沒有已提交事件。</p>
                        ) : (
                          <TextOnlyEventLog
                            page={selectedRestoreTextPlaybackPage}
                            onShowEarlier={() => setRestoreTextPlaybackPageState(
                              positionalEventLogPageStateForEarlier(
                                selectedRestoreTextPlaybackPage,
                              ),
                            )}
                            onShowNewer={() => setRestoreTextPlaybackPageState(
                              positionalEventLogPageStateForNewer(
                                selectedRestoreTextPlaybackPage,
                              ),
                            )}
                          />
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </section>

          <section className="settings-panel">
            <h2>模型與預算</h2>
            <label>
              供應商
              <select
                value={providerKind}
                disabled={providerControl.locked}
                aria-describedby={providerControl.locked ? "provider-mode-lock-note" : undefined}
                onChange={(event) => {
                  const next = event.target.value as ProviderKind;
                  setProviderKind(next);
                  setStatus(appStatus(next === "anthropic"
                    ? "已切換到 Claude；確認金鑰與預算後再開始。"
                    : "已切換到模擬供應商。"));
                }}
              >
                <option value="mock">模擬</option>
                <option value="anthropic">Claude</option>
              </select>
            </label>
            {providerControl.locked && (
              <>
                <p id="provider-mode-lock-note" className="settings-note">
                  {providerControl.explanation}
                </p>
                {providerControl.switchTarget !== null && (
                  <button
                    type="button"
                    disabled={eventLogReloading}
                    onClick={() => {
                      void loadExample(providerControl.switchTarget ?? providerKind);
                    }}
                  >
                    {providerControl.switchActionLabel}
                  </button>
                )}
              </>
            )}

            {providerKind === "mock" ? (
              <>
                <label>
                  模擬模式
                  <select value={mode} onChange={(event) => { setMode(event.target.value as MockMode); }}>
                    <option value="normal">正常</option>
                    <option value="chaotic">亂來</option>
                    <option value="refusal">拒答</option>
                    <option value="timeout">逾時</option>
                    <option value="auth">認證錯誤</option>
                    <option value="quota">額度錯誤</option>
                    <option value="rate_limited">限流錯誤</option>
                  </select>
                </label>
                <p>本機模擬請求：{mockProvider.current.requestCount}</p>
              </>
            ) : (
              <label>
                Claude API 金鑰
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    keyVault.current?.set(event.currentTarget.value);
                    setHasApiKey(keyVault.current?.hasKey() === true);
                    keyRevisionRef.current += 1;
                    setKeyRevision(keyRevisionRef.current);
                  }}
                />
              </label>
            )}

            {providerKind === "anthropic" && (
              <label>
                每分鐘最多呼叫（{MIN_CALLS_PER_MINUTE}～{MAX_CALLS_PER_MINUTE}）
                <input
                  type="number"
                  min={MIN_CALLS_PER_MINUTE}
                  max={MAX_CALLS_PER_MINUTE}
                  step="1"
                  value={callsPerMinute}
                  onChange={(event) => {
                    anthropicProvider.current?.setCallsPerMinute(event.currentTarget.valueAsNumber);
                    setCallsPerMinute(anthropicProvider.current?.callsPerMinute ?? DEFAULT_CALLS_PER_MINUTE);
                  }}
                />
              </label>
            )}

            <div className="budget-fields" aria-label="單局預算上限">
              <label>
                呼叫次數
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={Number.isFinite(maxCalls) ? maxCalls : ""}
                  placeholder="不限"
                  onChange={(event) => { void updateBudgetLimit("maxCalls", event.currentTarget.valueAsNumber); }}
                />
              </label>
              <label>
                token 總數
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={Number.isFinite(maxTokens) ? maxTokens : ""}
                  placeholder="不限"
                  onChange={(event) => { void updateBudgetLimit("maxTokens", event.currentTarget.valueAsNumber); }}
                />
              </label>
              <label>
                美元上限
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={Number.isFinite(maxUsd) ? maxUsd : ""}
                  placeholder="不限"
                  onChange={(event) => { void updateBudgetLimit("maxUsd", event.currentTarget.valueAsNumber); }}
                />
              </label>
            </div>

            <dl className="usage-summary">
              <div><dt>目前呼叫</dt><dd>{budgetUsage.calls}／{limitText(maxCalls)}</dd></div>
              <div><dt>目前 token</dt><dd>{budgetUsage.tokens.toLocaleString("zh-TW")}／{limitText(maxTokens)}</dd></div>
              <div><dt>目前費用</dt><dd>US${budgetUsage.usd.toFixed(4)}／{Number.isFinite(maxUsd) ? "US$" + maxUsd.toFixed(2) : "不限"}</dd></div>
              {budgetView.authoritative && (
                <>
                  <div><dt>已結算美元</dt><dd>US${budgetView.settledUsd.toFixed(4)}</dd></div>
                  <div><dt>預留美元</dt><dd>US${budgetView.reservedUsd.toFixed(4)}</dd></div>
                  <div><dt>已結算 token</dt><dd>{budgetView.settledTokens.toLocaleString("zh-TW")}</dd></div>
                  <div><dt>預留 token</dt><dd>{budgetView.reservedTokens.toLocaleString("zh-TW")}</dd></div>
                </>
              )}
              {providerKind === "anthropic" && Number.isFinite(maxCalls) && (
                <div>
                  <dt>剩餘呼叫</dt>
                  <dd>
                    {Math.max(0, maxCalls - budgetUsage.calls)} 次，
                    以每分鐘上限計至少還能玩約 {Math.floor(Math.max(0, maxCalls - budgetUsage.calls) / callsPerMinute)} 分鐘
                  </dd>
                </div>
              )}
              <div><dt>快取命中率</dt><dd>{(usageTotals.cacheHitRate * 100).toFixed(1)}%</dd></div>
            </dl>

            {schedulerStop !== null && (
              <BudgetStopPanel
                stop={schedulerStop}
                canClear={stopCanBeCleared}
                onClear={() => { void clearSchedulerStop(); }}
              />
            )}
            {budgetView.pendingReconciliation && (
              <BudgetReconciliationPanel
                onConfirm={() => { void confirmBudgetReconciliation(); }}
              />
            )}

            <p className="settings-note">建議建立本遊戲專用、有花費上限的金鑰。</p>
          </section>

          <section>
            <h2>世界與角色</h2>
            <p><strong>{activeWorldConfig.title}</strong>，{activeWorldConfig.scene.grid.width}×{activeWorldConfig.scene.grid.height} 格，{activeWorldConfig.scene.locations.length} 個區域，{activeWorldConfig.scene.objects.length} 個物件。</p>
            <p>角色：{profiles.map((profile) => profile.name).join("、")}。物品：{activeWorldConfig.items.map((item) => item.name).join("、")}。</p>
            <button
              type="button"
              disabled={eventLogReloading}
              onClick={() => { void loadExample(); }}
            >載入範例</button>
          </section>
        </aside>
      </div>
    </main>
  );
}
