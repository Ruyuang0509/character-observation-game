import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CommittedEvent } from "@cog/contracts";

import {
  INITIAL_EVENT_LOG_PAGE_STATE,
  attachEventLogFollower,
  eventLogPageStateForEarlier,
  selectEventLogPage,
} from "./app-ui.js";
import { EventLog, TextOnlyEventLog } from "./event-log.js";

function event(seq: number): CommittedEvent {
  return {
    event_id: `evt_event_log_${String(seq).padStart(6, "0")}`,
    run_id: "run_event_log_dom_test",
    seq,
    state_version: seq,
    tick: seq,
    type: "environment_event",
    actor_id: null,
    payload: {},
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [],
    log_text: `事件 ${seq}`,
  };
}

function findButton(node: ReactNode, label: string): ReactElement<{ onClick?: () => void }> {
  if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(node)) {
    throw new Error(`找不到按鈕：${label}`);
  }
  if (node.type === "button" && node.props.children === label) return node;
  for (const child of Children.toArray(node.props.children)) {
    try {
      return findButton(child, label);
    } catch {
      // Keep walking this React tree.
    }
  }
  throw new Error(`找不到按鈕：${label}`);
}

class EventLogElement extends EventTarget {
  readonly clientHeight = 100;
  #scrollHeight = 240;
  #scrollTop = 0;

  get scrollHeight(): number {
    return this.#scrollHeight;
  }

  get scrollTop(): number {
    return this.#scrollTop;
  }

  set scrollTop(value: number) {
    this.#scrollTop = Math.max(0, Math.min(value, this.#scrollHeight - this.clientHeight));
  }

  appendRows(count: number): void {
    this.#scrollHeight += count * 40;
  }

  /** A wider window rewraps rows: the range shrinks and the browser clamps. */
  shrinkContent(pixels: number): void {
    this.#scrollHeight -= pixels;
    const clamped = Math.min(this.#scrollTop, this.#scrollHeight - this.clientHeight);
    if (clamped !== this.#scrollTop) {
      this.#scrollTop = clamped;
      this.dispatchEvent(new Event("scroll"));
    }
  }

  userScrollsTo(value: number): void {
    this.scrollTop = value;
    this.dispatchEvent(new Event("scroll"));
  }
}

class JumpButtonElement extends EventTarget {
  hidden = false;
  readonly textContent = "跳到最新";

  click(): void {
    this.dispatchEvent(new Event("click"));
  }
}

describe("event log DOM following", () => {
  it("holds a scrolled-up viewport, then 跳到最新 resumes following appended rows", () => {
    const log = new EventLogElement();
    const jump = new JumpButtonElement();
    const follower = attachEventLogFollower(
      log as unknown as HTMLElement,
      jump as unknown as HTMLButtonElement,
    );
    try {
      follower.followNewEvents();
      log.userScrollsTo(20);
      expect(jump.hidden).toBe(false);
      const heldScrollTop = log.scrollTop;

      log.appendRows(2);
      follower.followNewEvents();
      expect(log.scrollTop).toBe(heldScrollTop);

      jump.click();
      expect(log.scrollTop).toBe(log.scrollHeight - log.clientHeight);
      expect(jump.hidden).toBe(true);

      log.appendRows(1);
      follower.followNewEvents();
      expect(log.scrollTop).toBe(log.scrollHeight - log.clientHeight);
    } finally {
      follower.dispose();
    }
  });

  it("snaps to the bottom as soon as a paused log re-enters the follow zone", () => {
    const log = new EventLogElement();
    const jump = new JumpButtonElement();
    const follower = attachEventLogFollower(
      log as unknown as HTMLElement,
      jump as unknown as HTMLButtonElement,
    );
    try {
      follower.followNewEvents();
      log.userScrollsTo(20);
      expect(jump.hidden).toBe(false);

      log.userScrollsTo(log.scrollHeight - log.clientHeight - 30);

      expect(log.scrollTop).toBe(log.scrollHeight - log.clientHeight);
      expect(jump.hidden).toBe(true);
      expect(follower.isFollowing()).toBe(true);
    } finally {
      follower.dispose();
    }
  });

  it("lets a paused reader leave the follow zone in small upward steps", () => {
    const log = new EventLogElement();
    const jump = new JumpButtonElement();
    const follower = attachEventLogFollower(
      log as unknown as HTMLElement,
      jump as unknown as HTMLButtonElement,
    );
    try {
      follower.followNewEvents();
      expect(log.scrollTop).toBe(140);

      for (const expectedScrollTop of [120, 100, 80, 60]) {
        log.userScrollsTo(log.scrollTop - 20);
        expect(log.scrollTop).toBe(expectedScrollTop);
      }
      expect(jump.hidden).toBe(false);
      expect(follower.isFollowing()).toBe(false);

      log.userScrollsTo(100);
      expect(log.scrollTop).toBe(140);
      expect(jump.hidden).toBe(true);
      expect(follower.isFollowing()).toBe(true);
    } finally {
      follower.dispose();
    }
  });

  it("stops following on the first small upward step, so appended rows cannot pull it back", () => {
    const log = new EventLogElement();
    const jump = new JumpButtonElement();
    const follower = attachEventLogFollower(
      log as unknown as HTMLElement,
      jump as unknown as HTMLButtonElement,
    );
    try {
      follower.followNewEvents();
      expect(log.scrollTop).toBe(140);

      log.userScrollsTo(120);
      expect(follower.isFollowing()).toBe(false);
      expect(jump.hidden).toBe(false);

      log.appendRows(1);
      follower.followNewEvents();
      expect(log.scrollTop).toBe(120);
    } finally {
      follower.dispose();
    }
  });

  it("keeps following when a resize clamps the bottom viewport upward", () => {
    const log = new EventLogElement();
    const jump = new JumpButtonElement();
    const follower = attachEventLogFollower(
      log as unknown as HTMLElement,
      jump as unknown as HTMLButtonElement,
    );
    try {
      follower.followNewEvents();
      expect(log.scrollTop).toBe(140);

      log.shrinkContent(40);
      expect(log.scrollTop).toBe(100);
      expect(follower.isFollowing()).toBe(true);
      expect(jump.hidden).toBe(true);

      log.appendRows(1);
      follower.followNewEvents();
      expect(log.scrollTop).toBe(log.scrollHeight - log.clientHeight);
    } finally {
      follower.dispose();
    }
  });

  it("does not resume following at the bottom of an earlier page", () => {
    const log = new EventLogElement();
    const jump = new JumpButtonElement();
    const follower = attachEventLogFollower(
      log as unknown as HTMLElement,
      jump as unknown as HTMLButtonElement,
      { canResumeFollowing: () => false },
    );
    try {
      follower.followNewEvents();
      follower.stopFollowing();

      log.userScrollsTo(20);
      log.userScrollsTo(log.scrollHeight - log.clientHeight - 30);

      expect(follower.isFollowing()).toBe(false);
      expect(jump.hidden).toBe(false);
    } finally {
      follower.dispose();
    }
  });
});

describe("paged event log React markup", () => {
  it("renders no more than 500 rows and wires the earlier/newer controls", () => {
    const events = Array.from({ length: 2_000 }, (_, index) => event(index + 1));
    const latest = selectEventLogPage(events, INITIAL_EVENT_LOG_PAGE_STATE);
    const showEarlier = vi.fn();
    const showNewer = vi.fn();
    const latestView = EventLog({
      page: latest,
      onShowEarlier: showEarlier,
      onShowNewer: showNewer,
    });
    const latestMarkup = renderToStaticMarkup(latestView);

    expect((latestMarkup.match(/<li(?:\s|>)/g) ?? [])).toHaveLength(500);
    // List markers continue from the first row's seq instead of restarting at 1.
    expect(latestMarkup).toContain('<ol class="event-log" start="1501">');
    expect(latestMarkup).toContain("顯示較早的事件");
    expect(latestMarkup).not.toContain("顯示較新的事件");
    findButton(latestView, "顯示較早的事件").props.onClick?.();
    expect(showEarlier).toHaveBeenCalledOnce();

    const earlier = selectEventLogPage(events, eventLogPageStateForEarlier(latest));
    const earlierView = EventLog({
      page: earlier,
      onShowEarlier: showEarlier,
      onShowNewer: showNewer,
    });
    const earlierMarkup = renderToStaticMarkup(earlierView);
    expect((earlierMarkup.match(/<li(?:\s|>)/g) ?? [])).toHaveLength(500);
    expect(earlierMarkup).toContain("顯示較早的事件");
    expect(earlierMarkup).toContain("顯示較新的事件");
    findButton(earlierView, "顯示較新的事件").props.onClick?.();
    expect(showNewer).toHaveBeenCalledOnce();
  });

  it("caps failed-restore text playback at the selected 500-row page", () => {
    const events = Array.from({ length: 10_804 }, (_, index) => event(index + 1));
    const latest = selectEventLogPage(events, INITIAL_EVENT_LOG_PAGE_STATE);
    const showEarlier = vi.fn();
    const showNewer = vi.fn();
    const view = TextOnlyEventLog({
      page: latest,
      onShowEarlier: showEarlier,
      onShowNewer: showNewer,
    });
    const markup = renderToStaticMarkup(view);

    expect((markup.match(/<li(?:\s|>)/g) ?? [])).toHaveLength(500);
    expect(markup).toContain('aria-label="原檔事件純文字播放"');
    expect(markup).toContain('data-event-seq="10305"');
    expect(markup).toContain('data-event-seq="10804"');
    expect(markup).not.toContain('data-event-seq="10304"');
    // Each marker carries its own seq, so out-of-order diagnostic files cannot show conflicting numbers.
    expect(markup).toContain('value="10305"');
    findButton(view, "顯示較早的事件").props.onClick?.();
    expect(showEarlier).toHaveBeenCalledOnce();
    expect(showNewer).not.toHaveBeenCalled();
  });

  it("shows ambient text in the muted span during text-only playback", () => {
    const ambientEvent = {
      ...event(1),
      type: "action_started",
      actor_id: "chr_xiaoqing",
      payload: {
        ambient_line: {
          line_id: "rl_text_only_1",
          slot: "alone",
          text: "把杯子轉正",
        },
      },
    } as CommittedEvent;
    const markup = renderToStaticMarkup(TextOnlyEventLog({
      page: selectEventLogPage([ambientEvent], INITIAL_EVENT_LOG_PAGE_STATE),
      onShowEarlier: () => undefined,
      onShowNewer: () => undefined,
    }));

    expect(markup).toContain('<span class="event-ambient-line">把杯子轉正</span>');
  });
});
