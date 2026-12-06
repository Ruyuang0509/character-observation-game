import { describe, expect, it } from "vitest";

import { attachEventLogFollower } from "./app-ui.js";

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
});
