import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CommittedEvent } from "@cog/contracts";
import { BUILT_IN_WORLD_CONFIG, createBuiltInSample } from "@cog/engine";

import { INITIAL_EVENT_LOG_PAGE_STATE, selectEventLogPage } from "./app-ui.js";
import { EventLog } from "./event-log.js";
import { projectDisplayState } from "./player.js";

vi.mock("@pixi/react", () => ({
  Application: "mock-pixi-application",
  extend: (): void => undefined,
  useApplication: () => ({ app: {} }),
  useTick: (): void => undefined,
}));

vi.mock("pixi.js", () => ({
  Container: class {},
  Graphics: class {},
  Text: class {},
}));

import {
  SceneAmbientOverlay,
  resolveSceneAmbientLinePlacement,
  sameAmbientOverlayActorState,
} from "./scene.js";
import { loadSceneArtForWorld } from "./scene-art.js";

function event(withAmbientLine: boolean): CommittedEvent {
  return {
    event_id: "evt_ambient_markup_000001",
    run_id: "run_ambient_markup",
    seq: 1,
    state_version: 1,
    tick: 1081,
    type: "action_started",
    actor_id: "chr_xiaoqing",
    payload: withAmbientLine ? {
      action_type: "wait",
      ambient_line: {
        line_id: "rl_xq_25",
        slot: "alone",
        text: "輕輕整理衣袖",
      },
    } : { action_type: "wait" },
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: ["chr_xiaoqing"],
    log_text: "小晴停下來休息。",
  } as CommittedEvent;
}

describe("ambient-line React markup", () => {
  it("renders decorative map text separately from speech and omits it when absent", () => {
    const art = loadSceneArtForWorld(BUILT_IN_WORLD_CONFIG);
    const projection = projectDisplayState(createBuiltInSample().world, []);
    const ambient = {
      eventId: "evt_ambient_markup_000001",
      actorId: "chr_xiaoqing",
      text: "輕輕整理衣袖",
      shownAtMs: 1_000,
    };

    const markup = renderToStaticMarkup(createElement(SceneAmbientOverlay, {
      art,
      projection,
      ambientLines: [ambient],
    }));
    expect(markup).toContain('class="scene-ambient-line');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("輕輕整理衣袖");
    expect(markup).not.toContain("blockquote");

    const emptyMarkup = renderToStaticMarkup(createElement(SceneAmbientOverlay, {
      art,
      projection,
      ambientLines: [],
    }));
    expect(emptyMarkup).not.toContain("scene-ambient-line");
    expect(emptyMarkup).not.toContain("輕輕整理衣袖");
  });

  it("recompares rendered positions only while the ambient overlay is non-empty", () => {
    const ambientLine = {
      eventId: "evt_ambient_markup_000001",
      actorId: "chr_xiaoqing",
      text: "整理衣袖",
      shownAtMs: 1_000,
    };
    const before = { chr_xiaoqing: { x: 3, y: 4 } };
    const after = { chr_xiaoqing: { x: 10, y: 4 } };

    expect(sameAmbientOverlayActorState(
      [ambientLine], before, after, [], [],
    )).toBe(false);
    expect(sameAmbientOverlayActorState([], before, after, [], [])).toBe(true);
  });

  it("recompares a visible reaction when its actor gains or changes a speech bubble", () => {
    const ambientLine = {
      eventId: "evt_ambient_markup_000001",
      actorId: "chr_xiaoqing",
      text: "整理衣袖",
      shownAtMs: 1_000,
    };
    const positions = { chr_xiaoqing: { x: 3, y: 4 } };
    const speech = {
      actorId: "chr_xiaoqing",
      text: "窗外下雨了。",
      placement: {
        eventId: "evt_speech_000001",
        leftPercent: 40,
        topPercent: 30,
        below: false,
        mode: "bubble" as const,
      },
    };

    expect(sameAmbientOverlayActorState(
      [ambientLine], positions, positions, [], [speech],
    )).toBe(false);
    expect(sameAmbientOverlayActorState(
      [ambientLine], positions, positions, [speech], [{ ...speech, text: "雨停了。" }],
    )).toBe(false);
    expect(sameAmbientOverlayActorState(
      [ambientLine],
      positions,
      positions,
      [speech],
      [{ ...speech, placement: { ...speech.placement, topPercent: 44 } }],
    )).toBe(false);
  });

  it("returns before reading actor state when no reactions are currently visible", () => {
    let positionReads = 0;
    let speechReads = 0;
    const positions = new Proxy({}, {
      get: () => {
        positionReads += 1;
        return { x: 3, y: 4 };
      },
    });
    const speech = new Proxy([], {
      get: (target, property, receiver) => {
        speechReads += 1;
        return Reflect.get(target, property, receiver);
      },
    });

    expect(sameAmbientOverlayActorState([], positions, positions, speech, speech)).toBe(true);
    expect(positionReads).toBe(0);
    expect(speechReads).toBe(0);
  });

  it("uses measured line width to choose right, left, then an in-stage vertical placement", () => {
    const right = resolveSceneAmbientLinePlacement({
      anchorX: 40,
      anchorY: 100,
      stageWidth: 320,
      stageHeight: 192,
      lineWidth: 80,
      lineHeight: 24,
      gap: 8,
      blockingRect: { left: 32, right: 48, top: 80, bottom: 112 },
      preferBelow: false,
    });
    expect(right.mode).toBe("right");

    const left = resolveSceneAmbientLinePlacement({
      anchorX: 280,
      anchorY: 100,
      stageWidth: 320,
      stageHeight: 192,
      lineWidth: 80,
      lineHeight: 24,
      gap: 8,
      blockingRect: { left: 272, right: 288, top: 80, bottom: 112 },
      preferBelow: false,
    });
    expect(left.mode).toBe("left");

    const speech = { left: 93, right: 227, top: 48, bottom: 112 };
    const vertical = resolveSceneAmbientLinePlacement({
      anchorX: 160,
      anchorY: 112,
      stageWidth: 320,
      stageHeight: 192,
      lineWidth: 252,
      lineHeight: 24,
      gap: 8,
      blockingRect: speech,
      preferBelow: true,
    });
    expect(vertical.mode).toBe("below");
    expect(vertical.left).toBeGreaterThanOrEqual(0);
    expect(vertical.left + 252).toBeLessThanOrEqual(320);
    expect(vertical.top).toBeGreaterThanOrEqual(0);
    expect(vertical.top + 24).toBeLessThanOrEqual(192);
    expect(vertical.top).toBeGreaterThanOrEqual(speech.bottom);

    const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    expect(styles).toMatch(/\.scene-ambient-line\s*\{[\s\S]*?max-width:\s*calc\(100% -/u);
    expect(styles).not.toMatch(/\.scene-ambient-line-flip/u);
  });

  it("renders the edge actor's ambient line with measurable placement metadata", () => {
    const art = loadSceneArtForWorld(BUILT_IN_WORLD_CONFIG);
    const baseProjection = projectDisplayState(createBuiltInSample().world, []);
    const projection = {
      ...baseProjection,
      renderedPositions: {
        ...baseProjection.renderedPositions,
        chr_xiaoqing: { x: art.grid.width - 1, y: 1 },
      },
    };
    const markup = renderToStaticMarkup(createElement(SceneAmbientOverlay, {
      art,
      projection,
      ambientLines: [{
        eventId: "evt_ambient_markup_edge",
        actorId: "chr_xiaoqing",
        text: "靠近地圖邊緣",
        shownAtMs: 1_000,
      }],
    }));

    expect(markup).toContain('data-positioned="false"');
    expect(markup).toContain('data-scene-actor-id="chr_xiaoqing"');
  });

  it("appends ambient text readably on its existing event row", () => {
    const row = event(true);
    const page = selectEventLogPage([row], INITIAL_EVENT_LOG_PAGE_STATE);
    const markup = renderToStaticMarkup(EventLog({
      page,
      onShowEarlier: () => undefined,
      onShowNewer: () => undefined,
    }));

    expect(markup).toContain('data-event-id="evt_ambient_markup_000001"');
    expect(markup).toContain('data-event-seq="1"');
    expect(markup).toContain('<span class="event-ambient-line">輕輕整理衣袖</span>');
    expect((markup.match(/<li(?:\s|>)/g) ?? [])).toHaveLength(1);

    const withoutAmbient = renderToStaticMarkup(EventLog({
      page: selectEventLogPage([event(false)], INITIAL_EVENT_LOG_PAGE_STATE),
      onShowEarlier: () => undefined,
      onShowNewer: () => undefined,
    }));
    expect(withoutAmbient).not.toContain("event-ambient-line");
  });
});
