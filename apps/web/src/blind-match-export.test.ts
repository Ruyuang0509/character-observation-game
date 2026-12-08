/// <reference types="node" />

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { assertNoIdentityLeaks, exportBlindMatch } from "../../../tools/blind-match/export.mjs";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "cog-blind-match-"));
  temporaryDirectories.push(directory);
  return directory;
}

function fixtureSave() {
  const profiles = [
    {
      character_id: "chr_xiaoqing",
      name: "小晴",
      summary: "小晴喜歡安靜看雨。",
      traits: ["細心", "慢熱"],
      speech_style: "話少，句子簡短。",
      likes: ["雨聲"],
      dislikes: ["吵鬧"],
      secrets: ["不應出現在卡片裡的祕密"],
      hard_limits: ["不應出現在卡片裡的界線"],
    },
    {
      character_id: "chr_azhe",
      name: "阿哲",
      summary: "阿哲習慣順手整理公共空間。",
      traits: ["外向", "務實"],
      speech_style: "直接而友善。",
      likes: ["修東西"],
      dislikes: ["拖延"],
      secrets: [],
      hard_limits: [],
    },
    {
      character_id: "chr_wenwen",
      name: "文文",
      summary: "文文常主動找室友聊天。",
      traits: ["親切", "好奇"],
      speech_style: "語氣柔和。",
      likes: ["甜點"],
      dislikes: ["冷場"],
      secrets: [],
      hard_limits: [],
    },
  ];
  const baseEvent = {
    run_id: "run_blind_fixture",
    state_version: 1,
    source: "rule",
    decision_id: "dec_blind_fixture",
    proposal_id: null,
    cause_event_ids: ["evt_hidden_cause"],
    perceived_by: ["chr_xiaoqing", "chr_azhe", "chr_wenwen"],
  };
  return {
    profiles,
    world_config: {
      scene: {
        locations: [
          { location_id: "loc_xiaoqing_room", name: "小晴的房間" },
          { location_id: "loc_wenwen_room", name: "文文的房間" },
        ],
        objects: [
          { object_id: "obj_azhe_bed", name: "阿哲的床" },
        ],
      },
      items: [
        { item_id: "itm_xiaoqing_book", name: "小晴的書" },
      ],
    },
    events: [
      {
        ...baseEvent,
        event_id: "evt_blind_000001",
        seq: 1,
        tick: 100,
        type: "action_started",
        actor_id: "chr_xiaoqing",
        payload: {
          target_id: "obj_azhe_bed",
          ambient_line: {
            line_id: "rl_xq_01",
            slot: "brush_past_familiar",
            text: "看了阿哲一眼",
          },
        },
        log_text: "小晴走到阿哲的床邊。",
      },
      {
        ...baseEvent,
        event_id: "evt_blind_000002",
        seq: 2,
        tick: 110,
        type: "utterance",
        actor_id: "chr_azhe",
        payload: { text: "小晴，早。" },
        log_text: "阿哲向小晴打招呼。",
      },
      {
        ...baseEvent,
        event_id: "evt_blind_000003",
        seq: 3,
        tick: 120,
        type: "action_started",
        actor_id: "chr_wenwen",
        payload: { location_id: "loc_wenwen_room" },
        log_text: "文文回到文文的房間。",
      },
      {
        ...baseEvent,
        event_id: "evt_blind_outside",
        seq: 4,
        tick: 700,
        type: "action_started",
        actor_id: "chr_xiaoqing",
        payload: {},
        log_text: "小晴在窗邊看雨。",
      },
    ],
  };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, {
    recursive: true,
    force: true,
  })));
});

describe("blind-match export", () => {
  it("removes identities, varies seeded permutations, and reproduces the same files", async () => {
    const root = await temporaryDirectory();
    const inputPath = join(root, "save.json");
    const firstOutput = join(root, "first");
    const secondOutput = join(root, "second");
    const fixture = fixtureSave();
    await writeFile(inputPath, JSON.stringify(fixture), "utf8");

    await exportBlindMatch({
      inputPath,
      outputDirectory: firstOutput,
      fromTick: 100,
      hours: 1,
      viewers: 2,
      seed: "repeatable-seed",
    });
    await exportBlindMatch({
      inputPath,
      outputDirectory: secondOutput,
      fromTick: 100,
      hours: 1,
      viewers: 2,
      seed: "repeatable-seed",
    });

    const viewer = await readFile(join(firstOutput, "viewer-01.md"), "utf8");
    const masked = await readFile(join(firstOutput, "viewer-01-masked.md"), "utf8");
    const cards = await readFile(join(firstOutput, "cards.md"), "utf8");
    const answer = JSON.parse(await readFile(join(firstOutput, "answer-key.json"), "utf8"));
    const repeatedAnswer = JSON.parse(await readFile(join(secondOutput, "answer-key.json"), "utf8"));

    expect(viewer).toContain("小反應：");
    expect(masked).not.toContain("小反應：");
    expect(viewer).not.toMatch(/小晴|阿哲|文文|(?:chr|obj|itm|run|evt|dec|rl)_/u);
    expect(masked).not.toMatch(/小晴|阿哲|文文|(?:chr|obj|itm|run|evt|dec|rl)_/u);
    expect(cards).not.toMatch(/小晴|阿哲|文文|祕密|界線|(?:chr|obj|itm|run|evt|dec|rl)_/u);
    expect(answer.viewers["viewer-01"]).not.toEqual(answer.viewers["viewer-02"]);
    expect(repeatedAnswer).toEqual(answer);
    expect(await readFile(join(secondOutput, "viewer-01.md"), "utf8")).toBe(viewer);
  });

  it("makes the self-check reject a planted character name", () => {
    const profiles = fixtureSave().profiles;
    expect(() => assertNoIdentityLeaks(
      new Map([["viewer-01.md", "[10:00] 小晴看著窗外。"]]),
      profiles,
    )).toThrow(/viewer-01\.md.*小晴/u);
  });
});
