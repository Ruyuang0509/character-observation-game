import { describe, expect, it } from "vitest";

import type {
  CommittedEvent,
  CurrentAction,
  ErrorResponse,
  RestoreIssue,
  WorldConfig,
} from "@cog/contracts";
import { BUILT_IN_WORLD_CONFIG } from "@cog/engine";

import {
  EVENT_LOG_PAGE_SIZE,
  EventLogReloadLock,
  INITIAL_EVENT_LOG_PAGE_STATE,
  INITIAL_POSITIONAL_EVENT_LOG_PAGE_STATE,
  SCENE_UTTERANCE_VISIBLE_TICKS,
  appStatus,
  cappedSpeedForProvider,
  currentActionActivityLabel,
  displayedAppStatus,
  eventLogPageStateAfterReload,
  eventLogPageStateForEarlier,
  eventLogPageStateForNewer,
  freezeEventLogPage,
  isObservationStartEligible,
  isEventLogNearBottom,
  paidSpeedNotice,
  playbackStatusTransition,
  presentRestoreIssue,
  providerModeControl,
  positionalEventLogPageStateForEarlier,
  positionalEventLogPageStateForNewer,
  resolveEventLogReload,
  restorePlaybackEvents,
  restoreIssuesFromResponse,
  sceneUtterancesForPrefix,
  selectEventLogPage,
  selectPositionalEventLogPage,
  simulationSpeedOptions,
  stopEventLogFollowing,
  textOnlyPlaybackEntries,
  unsupportedRestoreVersionMessage,
} from "./app-ui.js";

function action(overrides: Partial<CurrentAction> = {}): CurrentAction {
  return {
    action_type: "interact_with",
    target_id: "obj_stove",
    affordance_id: "aff_cook",
    started_tick: 1,
    end_tick: 10,
    interruptible: true,
    started_event_id: "evt_app_ui_action",
    ...overrides,
  } as CurrentAction;
}

function event(
  seq: number,
  tick: number,
  type: CommittedEvent["type"],
  actorId: string | null,
  payload: Record<string, unknown>,
): CommittedEvent {
  return {
    event_id: "evt_app_ui_" + String(seq).padStart(6, "0"),
    run_id: "run_app_ui_test",
    seq,
    state_version: seq,
    tick,
    type,
    actor_id: actorId,
    payload,
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [],
    log_text: "測試事件。",
  } as CommittedEvent;
}

function withAffordanceLabel(label: string): WorldConfig {
  const config: WorldConfig = structuredClone(BUILT_IN_WORLD_CONFIG);
  const affordance = config.scene.objects
    .find((object) => object.object_id === "obj_stove")
    ?.affordances.find((entry) => entry.affordance_id === "aff_cook");
  if (affordance === undefined) throw new Error("Missing built-in cooking affordance.");
  affordance.label = label;
  return config;
}

const DEFAULT_STATUS_CONTEXT = {
  paused: true,
  lockLost: false,
  stopMessage: null,
  budgetUsage: { calls: 0, tokens: 0, usd: 0 },
  budgetLimits: {
    maxCalls: Number.POSITIVE_INFINITY,
    maxTokens: Number.POSITIVE_INFINITY,
    maxUsd: Number.POSITIVE_INFINITY,
  },
} as const;

describe("event log following", () => {
  it("keeps following while the reader is near the newest event", () => {
    expect(isEventLogNearBottom({
      scrollHeight: 1_000,
      scrollTop: 752,
      clientHeight: 200,
    })).toBe(true);
  });

  it("stops following after the reader scrolls up", () => {
    expect(isEventLogNearBottom({
      scrollHeight: 1_000,
      scrollTop: 700,
      clientHeight: 200,
    })).toBe(false);
  });
});

describe("event log reload lock", () => {
  it("rejects a duplicate reload and blocks prefix-changing actions until completion", () => {
    const lock = new EventLogReloadLock();

    expect(lock.tryStart()).toBe(true);
    expect(lock.pending).toBe(true);
    expect(lock.tryStart()).toBe(false);

    lock.finish();
    expect(lock.pending).toBe(false);
    expect(lock.tryStart()).toBe(true);
  });

  it("gives the first prefix-changing action exclusive ownership and always releases it", async () => {
    const lock = new EventLogReloadLock();
    let releaseFirst = (): void => undefined;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const changes: string[] = [];

    const first = lock.runExclusive(async () => {
      changes.push("example-started");
      await firstGate;
      changes.push("example-finished");
    });
    const ignoredReload = await lock.runExclusive(async () => {
      changes.push("reload-started");
    });

    expect(ignoredReload).toBe(false);
    expect(changes).toEqual(["example-started"]);
    releaseFirst();
    await expect(first).resolves.toBe(true);
    expect(lock.pending).toBe(false);

    await expect(lock.runExclusive(async () => {
      throw new Error("import failed");
    })).rejects.toThrow("import failed");
    expect(lock.pending).toBe(false);
  });
});

describe("event log paging", () => {
  const events = (count: number): CommittedEvent[] => Array.from(
    { length: count },
    (_, index) => event(index + 1, index + 1, "environment_event", null, {}),
  );

  it.each([
    [0, 0, undefined, undefined],
    [1, 1, 1, 1],
    [499, 499, 1, 499],
    [500, 500, 1, 500],
    [501, 500, 2, 501],
    [10_000, 500, 9_501, 10_000],
  ] as const)(
    "renders the latest sequence window for %i displayed events",
    (count, expectedCount, firstSeq, lastSeq) => {
      const page = selectEventLogPage(events(count), INITIAL_EVENT_LOG_PAGE_STATE);

      expect(page.rows).toHaveLength(expectedCount);
      expect(page.rows[0]?.seq).toBe(firstSeq);
      expect(page.rows.at(-1)?.seq).toBe(lastSeq);
      expect(page.rows.length).toBeLessThanOrEqual(EVENT_LOG_PAGE_SIZE);
      expect(page.showNewer).toBe(false);
    },
  );

  it("slides the latest window as events arrive while following", () => {
    const before = selectEventLogPage(events(500), INITIAL_EVENT_LOG_PAGE_STATE);
    const after = selectEventLogPage(events(501), INITIAL_EVENT_LOG_PAGE_STATE);

    expect(before.rows.map(({ seq }) => seq)).toEqual(
      Array.from({ length: 500 }, (_, index) => index + 1),
    );
    expect(after.rows).toHaveLength(EVENT_LOG_PAGE_SIZE);
    expect(after.rows[0]?.seq).toBe(2);
    expect(after.rows.at(-1)?.seq).toBe(501);
  });

  it("grows a scrolled-up partial latest page from its first seq until the cap", () => {
    const partialLatest = selectEventLogPage(events(25), INITIAL_EVENT_LOG_PAGE_STATE);
    const scrolledState = stopEventLogFollowing(partialLatest, 10);

    const appended = selectEventLogPage(events(26), scrolledState);
    expect(appended.rows.map(({ seq }) => seq)).toEqual(
      Array.from({ length: 26 }, (_, index) => index + 1),
    );

    const full = selectEventLogPage(events(500), scrolledState);
    const overflow = selectEventLogPage(events(501), scrolledState);
    expect(full.rows).toHaveLength(EVENT_LOG_PAGE_SIZE);
    expect(overflow.rows).toHaveLength(EVENT_LOG_PAGE_SIZE);
    expect([overflow.rows[0]?.seq, overflow.rows.at(-1)?.seq]).toEqual([1, 500]);
    expect(overflow.showNewer).toBe(true);
  });

  it("keeps an earlier sequence page unchanged as later events arrive", () => {
    const latest = selectEventLogPage(events(1_000), INITIAL_EVENT_LOG_PAGE_STATE);
    const earlierState = eventLogPageStateForEarlier(latest);
    const before = selectEventLogPage(events(1_000), earlierState);
    const after = selectEventLogPage(events(1_001), earlierState);

    expect(before.rows.map(({ seq }) => seq)).toEqual(after.rows.map(({ seq }) => seq));
    expect(after.rows[0]?.seq).toBe(1);
    expect(after.rows.at(-1)?.seq).toBe(500);
    expect(after.showNewer).toBe(true);
  });

  it("moves across previous and newer page boundaries without passing either end", () => {
    const allEvents = events(1_001);
    const latest = selectEventLogPage(allEvents, INITIAL_EVENT_LOG_PAGE_STATE);
    expect([latest.rows[0]?.seq, latest.rows.at(-1)?.seq]).toEqual([502, 1_001]);

    const middle = selectEventLogPage(allEvents, eventLogPageStateForEarlier(latest));
    expect([middle.rows[0]?.seq, middle.rows.at(-1)?.seq]).toEqual([2, 501]);
    expect(middle.showEarlier).toBe(true);
    expect(middle.showNewer).toBe(true);

    const oldest = selectEventLogPage(allEvents, eventLogPageStateForEarlier(middle));
    expect(oldest.rows.map(({ seq }) => seq)).toEqual([1]);
    expect(oldest.showEarlier).toBe(false);
    expect(oldest.showNewer).toBe(true);
    expect(eventLogPageStateForEarlier(oldest)).toEqual({
      following: false,
      pageEndSeq: 1,
      pageStartSeq: null,
      visibleAnchorSeq: null,
    });

    const middleAgain = selectEventLogPage(allEvents, eventLogPageStateForNewer(oldest));
    expect([middleAgain.rows[0]?.seq, middleAgain.rows.at(-1)?.seq]).toEqual([2, 501]);
    const latestAgain = selectEventLogPage(allEvents, eventLogPageStateForNewer(middleAgain));
    expect([latestAgain.rows[0]?.seq, latestAgain.rows.at(-1)?.seq]).toEqual([502, 1_001]);
    expect(latestAgain.showNewer).toBe(false);
  });

  it("clamps a page anchor to a seek cursor below that page", () => {
    const latest = selectEventLogPage(events(10_000), INITIAL_EVENT_LOG_PAGE_STATE);
    const earlierState = eventLogPageStateForEarlier(latest);
    const sought = selectEventLogPage(events(240), earlierState);

    expect(sought.rows).toHaveLength(240);
    expect(sought.rows[0]?.seq).toBe(1);
    expect(sought.rows.at(-1)?.seq).toBe(240);
    expect(sought.resolvedPageEndSeq).toBe(240);
    expect(sought.showNewer).toBe(false);
  });

  it("resets a successful reload to the save's last page and preserves a failed reload", () => {
    const currentEvents = events(1_200);
    const currentLatest = selectEventLogPage(currentEvents, INITIAL_EVENT_LOG_PAGE_STATE);
    const currentState = eventLogPageStateForEarlier(currentLatest);
    const currentPage = selectEventLogPage(currentEvents, currentState);

    const successState = eventLogPageStateAfterReload(currentState, true);
    const loadedPage = selectEventLogPage(events(2_000), successState);
    expect(successState).toEqual(INITIAL_EVENT_LOG_PAGE_STATE);
    expect([loadedPage.rows[0]?.seq, loadedPage.rows.at(-1)?.seq]).toEqual([1_501, 2_000]);

    const failureState = eventLogPageStateAfterReload(currentState, false);
    const retainedPage = selectEventLogPage(currentEvents, failureState);
    expect(failureState).toBe(currentState);
    expect(retainedPage.rows.map(({ seq }) => seq)).toEqual(
      currentPage.rows.map(({ seq }) => seq),
    );
  });

  it("keeps the selected page snapshot frozen throughout a reload, including an empty page", () => {
    const emptyPage = selectEventLogPage([], INITIAL_EVENT_LOG_PAGE_STATE);
    const frozenEmpty = freezeEventLogPage(emptyPage, null);
    expect(selectEventLogPage(events(2), frozenEmpty).rows).toEqual([]);

    const partialPage = selectEventLogPage(events(25), INITIAL_EVENT_LOG_PAGE_STATE);
    const frozenPartial = freezeEventLogPage(partialPage, 10);
    expect(selectEventLogPage(events(26), frozenPartial).rows.map(({ seq }) => seq)).toEqual(
      Array.from({ length: 25 }, (_, index) => index + 1),
    );
  });

  it("restores the pre-reload page and follow mode exactly after a failed reload", () => {
    const cursorZeroState = INITIAL_EVENT_LOG_PAGE_STATE;
    const cursorZeroPage = selectEventLogPage([], cursorZeroState);
    const frozenCursorZero = freezeEventLogPage(cursorZeroPage, null);
    expect(frozenCursorZero).not.toBe(cursorZeroState);
    expect(resolveEventLogReload({
      pageState: cursorZeroState,
      following: true,
    }, false)).toEqual({
      pageState: cursorZeroState,
      following: true,
    });

    const partialLatest = selectEventLogPage(events(25), INITIAL_EVENT_LOG_PAGE_STATE);
    const scrolledState = stopEventLogFollowing(partialLatest, 10);
    const frozenScrolled = freezeEventLogPage(partialLatest, 10);
    expect(frozenScrolled).not.toBe(scrolledState);
    expect(resolveEventLogReload({
      pageState: scrolledState,
      following: false,
    }, false)).toEqual({
      pageState: scrolledState,
      following: false,
    });
  });

  it("pages rejected out-of-order events by stable array position", () => {
    const descending = events(501).reverse();
    const latest = selectPositionalEventLogPage(
      descending,
      INITIAL_POSITIONAL_EVENT_LOG_PAGE_STATE,
    );
    expect(latest.rows).toHaveLength(EVENT_LOG_PAGE_SIZE);
    expect([latest.rows[0]?.seq, latest.rows.at(-1)?.seq]).toEqual([500, 1]);

    const earlierState = positionalEventLogPageStateForEarlier(latest);
    const earlier = selectPositionalEventLogPage(descending, earlierState);
    expect(earlier.rows.map(({ seq }) => seq)).toEqual([501]);

    const newerState = positionalEventLogPageStateForNewer(earlier);
    const newer = selectPositionalEventLogPage(descending, newerState);
    expect(newer.rows.map(({ event_id }) => event_id)).toEqual(
      latest.rows.map(({ event_id }) => event_id),
    );
    expect(new Set(
      [...earlier.rows, ...newer.rows].map(({ event_id }) => event_id),
    ).size).toBe(501);
  });
});

describe("provider speed cap", () => {
  it("disables 2x and 4x for paid play", () => {
    expect(simulationSpeedOptions("anthropic", 1)).toEqual([
      { value: 0.5, selected: false, disabled: false },
      { value: 1, selected: true, disabled: false },
      { value: 2, selected: false, disabled: true },
      { value: 4, selected: false, disabled: true },
    ]);
  });

  it("caps an existing 4x selection at 1x when switching to paid", () => {
    expect(cappedSpeedForProvider("anthropic", 4)).toBe(1);
  });

  it("keeps all four speeds available for mock play", () => {
    expect(cappedSpeedForProvider("mock", 4)).toBe(4);
    expect(simulationSpeedOptions("mock", 4).map(({ disabled }) => disabled))
      .toEqual([false, false, false, false]);
  });

  it("shows the exact paid notice only for paid play", () => {
    expect(paidSpeedNotice("anthropic"))
      .toBe("付費模式先限 1×，避免角色反應排隊延遲。");
    expect(paidSpeedNotice("mock")).toBeNull();
  });
});

describe("character activity labels", () => {
  it.each([
    ["obj_stove", "aff_cook", "煮東西中"],
    ["obj_bed_wenwen", "aff_sleep_wenwen", "睡覺中"],
    ["obj_desk_wenwen", "aff_work_wenwen", "讀論文中"],
    ["obj_tv", "aff_watch_tv", "看電視中"],
  ])("resolves %s/%s from the active world config", (targetId, affordanceId, expected) => {
    expect(currentActionActivityLabel(action({
      target_id: targetId,
      affordance_id: affordanceId,
    }), BUILT_IN_WORLD_CONFIG)).toBe(expected);
  });

  it("falls back to the existing generic action label when content does not resolve", () => {
    expect(currentActionActivityLabel(action({
      target_id: "obj_missing",
      affordance_id: "aff_missing",
    }), BUILT_IN_WORLD_CONFIG)).toBe("使用物件中");
  });

  it("uses only own alias keys for configured labels", () => {
    expect(currentActionActivityLabel(
      action(),
      withAffordanceLabel("constructor"),
    )).toBe("constructor中");
  });

  it("falls back to the generic activity when a configured label is blank", () => {
    expect(currentActionActivityLabel(
      action(),
      withAffordanceLabel("   "),
    )).toBe("使用物件中");
  });
});

describe("map utterance lifetime", () => {
  it("keeps three speakers past two newer non-utterances, then expires by displayed tick", () => {
    const xiaoqing = event(1, 10, "utterance", "chr_xiaoqing", { text: "你有聽到雨聲嗎？" });
    const azhe = event(2, 11, "utterance", "chr_azhe", { text: "有，雨變大了。" });
    const wenwen = event(3, 12, "utterance", "chr_wenwen", { text: "窗邊聽得很清楚。" });
    const movement = event(4, 20, "environment_event", "chr_azhe", { kind: "movement_timing" });
    const weather = event(5, 21, "environment_event", null, { kind: "weather" });
    const prefix = [xiaoqing, azhe, wenwen, movement, weather];

    expect(sceneUtterancesForPrefix(prefix, 21)).toEqual([
      { eventId: xiaoqing.event_id, actorId: "chr_xiaoqing", text: "你有聽到雨聲嗎？" },
      { eventId: azhe.event_id, actorId: "chr_azhe", text: "有，雨變大了。" },
      { eventId: wenwen.event_id, actorId: "chr_wenwen", text: "窗邊聽得很清楚。" },
    ]);
    expect(sceneUtterancesForPrefix(
      prefix,
      12 + SCENE_UTTERANCE_VISIBLE_TICKS + 1,
    )).toEqual([]);
  });

  it("rebuilds the latest utterance per speaker from the sought prefix", () => {
    const earlier = event(1, 10, "utterance", "chr_xiaoqing", { text: "第一句" });
    const otherSpeaker = event(2, 12, "utterance", "chr_azhe", { text: "阿哲的話" });
    const later = event(3, 20, "utterance", "chr_xiaoqing", { text: "第二句" });

    expect(sceneUtterancesForPrefix([earlier, otherSpeaker, later], 20)
      .map(({ eventId }) => eventId)).toEqual([otherSpeaker.event_id, later.event_id]);
    expect(sceneUtterancesForPrefix([earlier], 10)
      .map(({ eventId }) => eventId)).toEqual([earlier.event_id]);
  });
});

describe("playback status", () => {
  it("moves through start, pause, and resume", () => {
    const started = playbackStatusTransition(appStatus("範例已載入，可以開始觀察。"), false);
    expect(displayedAppStatus(started, {
      ...DEFAULT_STATUS_CONTEXT,
      paused: false,
    }).text).toBe("觀察中…");
    const paused = playbackStatusTransition(started, true);
    expect(displayedAppStatus(paused, DEFAULT_STATUS_CONTEXT).text).toBe("已暫停。");
    expect(displayedAppStatus(playbackStatusTransition(paused, false), {
      ...DEFAULT_STATUS_CONTEXT,
      paused: false,
    }).text).toBe("觀察中…");
  });

  it.each(["warning", "error", "stop"] as const)(
    "does not replace an active %s message",
    (tone) => {
      const protectedStatus = appStatus("需要保留的訊息", tone);
      expect(playbackStatusTransition(protectedStatus, false)).toBe(protectedStatus);
      expect(playbackStatusTransition(protectedStatus, true)).toBe(protectedStatus);
    },
  );

  it("keeps a budget stop visible when backgrounding auto-pauses playback", () => {
    const backgroundPause = appStatus("分頁進入背景，已自動暫停。");
    expect(displayedAppStatus(backgroundPause, {
      ...DEFAULT_STATUS_CONTEXT,
      stopMessage: "本局的呼叫次數預算已用完。",
    })).toEqual(appStatus("本局的呼叫次數預算已用完。", "stop"));
  });

  it("does not claim playback started when start or resume was refused", () => {
    const attemptedStart = playbackStatusTransition(appStatus("準備開始。"), false);
    expect(displayedAppStatus(attemptedStart, {
      ...DEFAULT_STATUS_CONTEXT,
      stopMessage: "供應商已停止。",
    }).text).toBe("供應商已停止。");
    expect(displayedAppStatus(attemptedStart, DEFAULT_STATUS_CONTEXT).text).toBe("已暫停。");
  });

  it("shows only a currently applicable 80% warning", () => {
    const started = playbackStatusTransition(appStatus("準備開始。"), false);
    const nearLimit = {
      ...DEFAULT_STATUS_CONTEXT,
      paused: false,
      budgetUsage: { calls: 80, tokens: 0, usd: 0 },
      budgetLimits: { ...DEFAULT_STATUS_CONTEXT.budgetLimits, maxCalls: 100 },
    };
    expect(displayedAppStatus(started, nearLimit)).toEqual(
      appStatus("本局呼叫次數已使用八成。", "warning"),
    );
    expect(displayedAppStatus(started, {
      ...nearLimit,
      budgetLimits: { ...nearLimit.budgetLimits, maxCalls: 200 },
    }).text).toBe("觀察中…");
    expect(displayedAppStatus(playbackStatusTransition(started, true), {
      ...nearLimit,
      paused: true,
      budgetLimits: { ...nearLimit.budgetLimits, maxCalls: 200 },
    }).text).toBe("已暫停。");
  });

  it("keeps lock and error messages ahead of playback", () => {
    const started = playbackStatusTransition(appStatus("準備開始。"), false);
    expect(displayedAppStatus(started, {
      ...DEFAULT_STATUS_CONTEXT,
      paused: false,
      lockLost: true,
    })).toEqual(appStatus("另一個分頁已接手", "error"));
    const error = appStatus("載入失敗。", "error");
    expect(displayedAppStatus(error, DEFAULT_STATUS_CONTEXT)).toBe(error);
  });
});

describe("observation start eligibility", () => {
  const ELIGIBLE = {
    worldLoaded: true,
    replaying: false,
    lockLost: false,
    stopped: false,
    providerUsable: true,
  } as const;

  it("allows playback only when every start requirement is satisfied", () => {
    expect(isObservationStartEligible(ELIGIBLE)).toBe(true);
    expect(isObservationStartEligible({ ...ELIGIBLE, lockLost: true })).toBe(false);
    expect(isObservationStartEligible({ ...ELIGIBLE, stopped: true })).toBe(false);
    expect(isObservationStartEligible({ ...ELIGIBLE, providerUsable: false })).toBe(false);
  });

  it("rejects continue after a background pause before a world is loaded", () => {
    expect(isObservationStartEligible({ ...ELIGIBLE, worldLoaded: false })).toBe(false);
  });

  it("rejects continue after a background pause during replay", () => {
    expect(isObservationStartEligible({ ...ELIGIBLE, replaying: true })).toBe(false);
  });
});

describe("provider mode control", () => {
  it.each([
    ["mock", "anthropic", "Claude"],
    ["anthropic", "mock", "模擬"],
  ] as const)(
    "locks a loaded %s run and offers an explicit new %s run",
    (current, target, targetLabel) => {
      const control = providerModeControl(current, true);

      expect(control.locked).toBe(true);
      expect(control.switchTarget).toBe(target);
      expect(control.explanation).toContain("固定使用");
      expect(control.switchActionLabel).toBe(`改用${targetLabel}並建立新遊戲局`);
    },
  );

  it("keeps the selector editable before a run is loaded", () => {
    expect(providerModeControl("mock", false)).toEqual({
      locked: false,
      switchTarget: null,
      explanation: null,
      switchActionLabel: null,
    });
  });
});

describe("restore diagnostics", () => {
  it("marks a non-array event collection as unavailable for text playback", () => {
    expect(restorePlaybackEvents({})).toBeNull();

    const playable = [event(1, 10, "environment_event", null, {})];
    expect(restorePlaybackEvents(playable)).toBe(playable);
  });

  it("presents the issue code, every supplied target, and detail with Traditional Chinese labels", () => {
    const issue: RestoreIssue = {
      code: "OWNER_EVIDENCE_MISSING",
      actor_id: "chr_xiaoqing",
      event_id: "evt_restore_000001",
      item_id: "itm_key",
      detail: "原檔缺少持有者轉移證據。",
    };

    expect(presentRestoreIssue(issue)).toEqual({
      code: "OWNER_EVIDENCE_MISSING",
      label: "缺少持有者證據",
      location: "定位：角色 chr_xiaoqing、事件 evt_restore_000001、物品 itm_key",
      detail: "原檔缺少持有者轉移證據。",
    });
  });

  it.each([
    ["PLAN_EVIDENCE_MISSING", "缺少計畫證據"],
    ["PATH_EVIDENCE_MISSING", "缺少路徑證據"],
    ["REPLAY_EVIDENCE_MISSING", "缺少回放證據"],
    ["VERSION_EVIDENCE_MISSING", "缺少版本證據"],
    ["FACT_TEXT_EVIDENCE_MISSING", "缺少事實文字證據"],
    ["ENTERTAINMENT_EVIDENCE_MISSING", "缺少娛樂狀態證據"],
    ["PAYLOAD_VERSION_UNSUPPORTED", "事件內容版本不支援"],
  ] as const)("translates %s", (code, label) => {
    expect(presentRestoreIssue({ code, detail: "detail" })).toMatchObject({
      label,
      location: "定位：角色 未提供、事件 未提供、物品 未提供",
    });
  });

  it("only exposes structured issues from SCHEMA_INVALID responses", () => {
    const issue: RestoreIssue = {
      code: "VERSION_EVIDENCE_MISSING",
      detail: "missing version evidence",
    };
    const response: ErrorResponse = {
      schema_version: "cog.v1",
      request_id: "req_restore_ui",
      error: {
        code: "SCHEMA_INVALID",
        http_status: 422,
        message: "請求格式不符合資料契約。",
        retryable: false,
        retry_hint: { kind: "stop", attempts_left: 0 },
        violations: [],
        restore_issues: [issue],
      },
    };

    expect(restoreIssuesFromResponse(response)).toEqual([issue]);
    response.error.code = "VERSION_UNSUPPORTED";
    expect(restoreIssuesFromResponse(response)).toEqual([]);
  });

  it("names the unsupported ruleset version", () => {
    expect(unsupportedRestoreVersionMessage({
      versions: {
        engine_version: "0.1.0",
        ruleset_version: "rs_future.9",
        content_version: "apt4.0",
        prompt_template_version: "pt_char_action.1",
        log_template_version: "lt_zh_tw.1",
      },
    })).toBe("無法還原：不支援規則版本 rs_future.9。");
  });

  it("builds text-only playback directly from committed event text without scene assets", () => {
    const spoken = event(1, 10, "utterance", "chr_xiaoqing", { text: "逐字台詞" });
    const environment = event(2, 11, "environment_event", null, { kind: "rain" });
    spoken.log_text = "  原始事件文字\n";
    environment.log_text = "";

    expect(textOnlyPlaybackEntries([spoken, environment])).toEqual([
      {
        eventId: spoken.event_id,
        seq: 1,
        text: "  原始事件文字\n",
        ambientText: null,
        utterance: "逐字台詞",
      },
      {
        eventId: environment.event_id,
        seq: 2,
        text: "",
        ambientText: null,
        utterance: null,
      },
    ]);
  });
});
