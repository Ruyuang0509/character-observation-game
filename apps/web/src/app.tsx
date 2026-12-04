import { BUILT_IN_PROFILES, BUILT_IN_WORLD_CONFIG } from "@cog/engine";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  CharacterProfile,
  CommittedEvent,
  Position,
  SaveSnapshot,
  WorldState,
} from "@cog/contracts";

import { assertAnimationsAvailable } from "./animation-registry.js";
import { ApiClient, HttpError } from "./api.js";
import { MockProvider, type MockMode } from "./mock-provider.js";
import { PrefixPlayer } from "./player.js";
import { prepareReplay } from "./replay.js";
import { ApartmentScene } from "./scene.js";
import { SimulationScheduler, type SimulationSpeed } from "./scheduler.js";

const RUN_STORAGE = "cog.current-run";

function positionsFrom(state: WorldState): Record<string, Position> {
  return Object.fromEntries(state.characters.map((character) => [
    character.character_id,
    { ...character.position },
  ]));
}

function actionLabel(type: string | undefined): string {
  const labels: Record<string, string> = {
    move_to: "移動中",
    talk_to: "交談中",
    interact_with: "使用物件",
    use_item: "使用物品",
    wait: "等待",
  };
  return type === undefined ? "無" : labels[type] ?? type;
}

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

export function App(): React.JSX.Element {
  const api = useRef(new ApiClient());
  const provider = useRef(new MockProvider());
  const player = useRef(new PrefixPlayer());
  const scheduler = useRef<SimulationScheduler | null>(null);
  const versionStates = useRef(new Map<number, WorldState>());
  const initialState = useRef<WorldState | null>(null);
  const replayResult = useRef<boolean | null>(null);

  const [world, setWorld] = useState<WorldState | null>(null);
  const [displayedEvents, setDisplayedEvents] = useState<CommittedEvent[]>([]);
  const [renderedPositions, setRenderedPositions] = useState<Record<string, Position>>({});
  const [paused, setPaused] = useState(true);
  const [speed, setSpeed] = useState<SimulationSpeed>(1);
  const [mode, setMode] = useState<MockMode>("normal");
  const [status, setStatus] = useState("請先載入範例。");
  const [lockLost, setLockLost] = useState(false);
  const [needsResume, setNeedsResume] = useState(false);
  const [lastSaveId, setLastSaveId] = useState<string | null>(null);
  const [lastExport, setLastExport] = useState<SaveSnapshot | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [replayMatches, setReplayMatches] = useState<boolean | null>(null);

  const profiles = BUILT_IN_PROFILES as CharacterProfile[];
  const worldConfig = BUILT_IN_WORLD_CONFIG;

  const syncDebug = useCallback(() => {
    if (!import.meta.env.DEV) return;
    const replayComparisons = window.__cog?.replayComparisons ?? [];
    window.__cog = {
      get providerRequestCount() { return provider.current.requestCount; },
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
        setDisplayedEvents([...played.displayed]);
        setRenderedPositions({ ...played.renderedPositions });
        if (wasPaused) current.pause();
      },
      flushDecisions: async () => { await scheduler.current?.flush(); },
    };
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
    const instance = new SimulationScheduler(api.current, provider.current, {
      onAdvance: async (events) => { await queueEvents(events); },
      onCommit: async (result) => { await queueEvents(result.events); },
      onPauseChange: (isPaused) => {
        if (isPaused) player.current.pause();
        else player.current.resume();
        setPaused(isPaused);
      },
      onRunLocked: () => {
        setLockLost(true);
        setStatus("另一個分頁已接手");
      },
      onError: (message) => { setStatus(message); },
    });
    scheduler.current = instance;
    return () => {
      instance.stop();
    };
  }, [queueEvents]);

  const finishReplay = useCallback(() => {
    player.current.pause();
    setReplaying(false);
    setStatus(replayResult.current === true
      ? "回放完成，所有狀態雜湊都一致。"
      : "回放偵測到狀態雜湊不一致。");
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
      setDisplayedEvents([...snapshot.displayed]);
      setRenderedPositions({ ...snapshot.renderedPositions });
      syncDebug();
      if (replaying && !player.current.isAnimating) finishReplay();
    }, Math.max(16, 120 / speed));
    return () => { clearInterval(timer); };
  }, [finishReplay, paused, replaying, speed, syncDebug]);

  useEffect(() => {
    provider.current.mode = mode;
    syncDebug();
  }, [mode, syncDebug]);

  useEffect(() => {
    scheduler.current?.setSpeed(speed);
  }, [speed]);

  useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState !== "hidden") return;
      scheduler.current?.pause();
      setNeedsResume(true);
      setStatus("分頁進入背景，已自動暫停。");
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
        const events = await api.current.events();
        initialState.current = summary.state;
        setWorld(summary.state);
        versionStates.current.set(summary.state.state_version, summary.state);
        player.current.reset(positionsFrom(summary.state), summary.state.sim_tick);
        player.current.enqueue(events.events);
        player.current.playAvailable();
        const snapshot = player.current.snapshot();
        setDisplayedEvents([...snapshot.displayed]);
        setRenderedPositions({ ...snapshot.renderedPositions });
        setStatus("已接續上次的遊戲局。");
        syncDebug();
      } catch (error) {
        localStorage.removeItem(RUN_STORAGE);
        if (error instanceof HttpError && error.code === "RUN_LOCKED") {
          setLockLost(true);
          setStatus("另一個分頁已接手");
        }
      }
    })();
  }, [syncDebug]);

  useEffect(() => { syncDebug(); }, [displayedEvents, renderedPositions, syncDebug]);

  const loadExample = useCallback(async () => {
    try {
      assertAnimationsAvailable(worldConfig);
      scheduler.current?.pause();
      const created = await api.current.createRun(worldConfig, profiles);
      localStorage.setItem(RUN_STORAGE, created.run_id);
      initialState.current = created.state;
      versionStates.current.clear();
      versionStates.current.set(created.state.state_version, created.state);
      player.current.reset(positionsFrom(created.state), created.state.sim_tick);
      player.current.enqueue(created.events);
      setDisplayedEvents([]);
      setRenderedPositions(positionsFrom(created.state));
      setWorld(created.state);
      setLockLost(false);
      setLastSaveId(null);
      setLastExport(null);
      replayResult.current = null;
      setReplayMatches(null);
      if (import.meta.env.DEV && window.__cog !== undefined) {
        window.__cog.replayComparisons = [];
      }
      setStatus("範例已載入，可以開始觀察。");
      syncDebug();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "載入範例失敗。");
    }
  }, [profiles, syncDebug, worldConfig]);

  const save = useCallback(async () => {
    if (api.current.runId === null) return;
    try {
      const saveId = await api.current.save("公寓觀察存檔");
      const snapshot = await api.current.exportSave(saveId);
      setLastSaveId(saveId);
      setLastExport(snapshot);
      versionStates.current.set(snapshot.state.state_version, snapshot.state);
      setStatus("已儲存目前進度。");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "儲存失敗。");
    }
  }, []);

  const load = useCallback(async () => {
    if (lastSaveId === null) {
      setStatus("目前沒有可讀取的存檔。");
      return;
    }
    try {
      scheduler.current?.pause();
      await api.current.load(lastSaveId);
      const snapshot = await api.current.exportSave(lastSaveId);
      const base = initialState.current ?? snapshot.state;
      player.current.reset(positionsFrom(base), base.sim_tick);
      player.current.enqueue(snapshot.events);
      player.current.resume();
      player.current.playAvailable();
      player.current.pause();
      const played = player.current.snapshot();
      setDisplayedEvents([...played.displayed]);
      setRenderedPositions({ ...played.renderedPositions });
      setWorld(snapshot.state);
      setStatus("已讀取存檔。");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "讀取失敗。");
    }
  }, [lastSaveId]);

  const replay = useCallback(async () => {
    if (lastExport === null) {
      setStatus("請先儲存或匯入一份存檔。");
      return;
    }
    scheduler.current?.pause();
    setReplaying(true);
    setReplayMatches(null);
    replayResult.current = null;
    setStatus("正在驗證回放狀態雜湊。");
    const base = initialState.current ?? lastExport.state;
    const prepared = prepareReplay(lastExport, positionsFrom(base), versionStates.current);
    replayResult.current = prepared.matches;
    setReplayMatches(prepared.matches);
    if (import.meta.env.DEV && window.__cog !== undefined) {
      window.__cog.replayComparisons = [...prepared.comparisons];
    }
    player.current.reset(positionsFrom(base), base.sim_tick);
    player.current.enqueue(prepared.displayed);
    player.current.resume();
    const replayStart = player.current.snapshot();
    setDisplayedEvents([]);
    setRenderedPositions({ ...replayStart.renderedPositions });
    setStatus(prepared.matches
      ? "雜湊驗證完成，正從第一個事件依序回放。"
      : "回放偵測到狀態雜湊不一致。");
    if (!player.current.isAnimating) finishReplay();
  }, [finishReplay, lastExport]);

  const skipReplay = useCallback(() => {
    if (!replaying) return;
    player.current.resume();
    player.current.playAvailable();
    const played = player.current.snapshot();
    setDisplayedEvents([...played.displayed]);
    setRenderedPositions({ ...played.renderedPositions });
    finishReplay();
  }, [finishReplay, replaying]);

  const importFile = useCallback(async (file: File) => {
    try {
      const snapshot = JSON.parse(await file.text()) as SaveSnapshot;
      const imported = await api.current.importSave(snapshot);
      localStorage.setItem(RUN_STORAGE, imported.run_id);
      initialState.current = snapshot.state;
      player.current.reset(positionsFrom(snapshot.state), snapshot.state.sim_tick);
      setWorld(snapshot.state);
      setRenderedPositions(positionsFrom(snapshot.state));
      setLastSaveId(imported.save_id);
      setLastExport(snapshot);
      setStatus("存檔已匯入成新的遊戲局。");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "匯入失敗。");
    }
  }, []);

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
  const currentUtterance = useMemo(() => {
    const event = displayedEvents.at(-1);
    const text = event?.payload["text"];
    return event?.type === "utterance" && event.actor_id !== null && typeof text === "string"
      ? { actorId: event.actor_id, text }
      : undefined;
  }, [displayedEvents]);

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <h1>角色觀察屋</h1>
          <p>看三位室友在雨夜公寓裡自行生活與交談。</p>
        </div>
        <output className={lockLost ? "status status-error" : "status"} aria-live="polite">{status}</output>
      </header>

      <section className="control-bar" aria-label="播放控制">
        <button type="button" onClick={() => scheduler.current?.start()} disabled={world === null || lockLost || replaying}>開始</button>
        <button type="button" onClick={() => scheduler.current?.pause()} disabled={world === null}>暫停</button>
        <button type="button" onClick={() => scheduler.current?.step()} disabled={world === null || lockLost || replaying}>單步</button>
        {([0.5, 1, 2, 4] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={speed === value ? "selected" : ""}
            aria-pressed={speed === value}
            onClick={() => setSpeed(value)}
          >
            速度 {value}×
          </button>
        ))}
        {needsResume && (
          <button type="button" onClick={() => {
            setNeedsResume(false);
            scheduler.current?.start();
            setStatus("已繼續。");
          }}>繼續</button>
        )}
      </section>

      <div className="workspace">
        <section className="scene-panel">
          <h2>公寓現況</h2>
          {world === null ? (
            <div className="empty-scene">載入範例後，角色會出現在這裡。</div>
          ) : (
            <ApartmentScene
              worldConfig={worldConfig}
              profiles={profiles}
              positions={renderedPositions}
              paused={paused && !replaying}
              {...(currentUtterance === undefined ? {} : { utterance: currentUtterance })}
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
                  <div><dt>目前行動</dt><dd>{actionLabel(character.current_action?.action_type)}</dd></div>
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
          <ol className="event-log">
            {displayedEvents.map((event) => (
              <li key={event.event_id} data-event-id={event.event_id}>
                <span className="event-seq">#{event.seq}</span>
                <span>{event.log_text}</span>
                {event.type === "utterance" && typeof event.payload["text"] === "string" && (
                  <blockquote className="speech-bubble" data-event-id={event.event_id}>
                    {event.payload["text"]}
                  </blockquote>
                )}
              </li>
            ))}
          </ol>
        </section>

        <aside className="tools-panel">
          <section>
            <h2>存檔與回放</h2>
            <div className="button-row">
              <button type="button" onClick={() => { void save(); }} disabled={world === null}>儲存</button>
              <button type="button" onClick={() => { void load(); }} disabled={lastSaveId === null}>讀檔</button>
              <button type="button" onClick={() => {
                if (lastExport !== null) downloadSnapshot(lastExport);
              }} disabled={lastExport === null}>匯出</button>
              <label className="file-button">
                匯入
                <input type="file" accept="application/json" onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file !== undefined) void importFile(file);
                }} />
              </label>
              <button type="button" onClick={() => { void replay(); }} disabled={lastExport === null || replaying}>從頭回放</button>
              {replaying && <button type="button" onClick={skipReplay}>跳到結尾</button>}
            </div>
            {replayMatches === false && <p className="mismatch">回放錯誤：狀態雜湊不一致。</p>}
          </section>

          <section>
            <h2>模擬供應商設定</h2>
            <label>
              模式
              <select value={mode} onChange={(event) => { setMode(event.target.value as MockMode); }}>
                <option value="normal">正常</option>
                <option value="chaotic">亂來</option>
                <option value="refusal">拒答</option>
                <option value="timeout">逾時</option>
              </select>
            </label>
            <p>本機模擬請求：{provider.current.requestCount}</p>
          </section>

          <section>
            <h2>世界與角色</h2>
            <p><strong>{worldConfig.title}</strong>，{worldConfig.scene.grid.width}×{worldConfig.scene.grid.height} 格，{worldConfig.scene.locations.length} 個區域，{worldConfig.scene.objects.length} 個物件。</p>
            <p>角色：{profiles.map((profile) => profile.name).join("、")}。物品：{worldConfig.items.map((item) => item.name).join("、")}。</p>
            <button type="button" onClick={() => { void loadExample(); }}>載入範例</button>
          </section>
        </aside>
      </div>
    </main>
  );
}
