/// <reference types="node" />

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

describe("M4 responsive scene layout", () => {
  it("keeps a 720px stage beside a 256px summary at exactly 1024px", () => {
    const rootRem = 16;
    const viewport = 64 * rootRem;
    const shellPadding = 2 * rootRem;
    const gap = 1 * rootRem;
    const stage = 45 * rootRem;
    const summary = 16 * rootRem;
    expect(shellPadding + stage + gap + summary).toBe(viewport);
    expect(styles).toContain("--summary-width-compact: 16rem");
    expect(styles).toMatch(
      /@media \(max-width: 68rem\)[\s\S]*?grid-template-columns: minmax\(45rem, 1fr\) var\(--summary-width-compact\)/,
    );
  });

  it.each([
    [1440, false],
    [1024, false],
    [360, true],
  ] as const)("uses the authored stack threshold at %ipx", (viewport, stacked) => {
    expect(viewport < 64 * 16).toBe(stacked);
    expect(styles).toMatch(
      /@media \(width < 64rem\)[\s\S]*?\.workspace \{\s*grid-template-columns: 1fr;/,
    );
  });
});
