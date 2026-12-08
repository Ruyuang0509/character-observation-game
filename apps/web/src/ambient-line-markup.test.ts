import { readFileSync } from "node:fs";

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

import { SceneAmbientOverlay } from "./scene.js";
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

    const markup = renderToStaticMarkup(SceneAmbientOverlay({
      art,
      projection,
      ambientLines: [ambient],
    }));
    expect(markup).toContain('class="scene-ambient-line');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("輕輕整理衣袖");
    expect(markup).not.toContain("blockquote");

    const emptyMarkup = renderToStaticMarkup(SceneAmbientOverlay({
      art,
      projection,
      ambientLines: [],
    }));
    expect(emptyMarkup).not.toContain("scene-ambient-line");
    expect(emptyMarkup).not.toContain("輕輕整理衣袖");
  });

  it("places ambient text outside speech bounds and flips it at the map edge", () => {
    const art = loadSceneArtForWorld(BUILT_IN_WORLD_CONFIG);
    const baseProjection = projectDisplayState(createBuiltInSample().world, []);
    const projection = {
      ...baseProjection,
      renderedPositions: {
        ...baseProjection.renderedPositions,
        chr_xiaoqing: { x: art.grid.width - 1, y: 1 },
      },
    };
    const markup = renderToStaticMarkup(SceneAmbientOverlay({
      art,
      projection,
      ambientLines: [{
        eventId: "evt_ambient_markup_edge",
        actorId: "chr_xiaoqing",
        text: "靠近地圖邊緣",
        shownAtMs: 1_000,
      }],
    }));

    expect(markup).toContain("scene-ambient-line-flip");
    const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
    expect(styles).toMatch(
      /\.scene-ambient-line\s*\{[\s\S]*?translate\(\s*calc\(var\(--scene-bubble-width\) \/ 2 \+ var\(--space-2\)\)/u,
    );
    expect(styles).toMatch(
      /\.scene-ambient-line-flip[\s\S]*?calc\(-100% - var\(--scene-bubble-width\) \/ 2 - var\(--space-2\)\)/u,
    );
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
