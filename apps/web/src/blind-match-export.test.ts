/// <reference types="node" />

import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
  it("removes complete save ID tokens before replacing character names", async () => {
    const root = await temporaryDirectory();
    const inputPath = join(root, "save.json");
    const output = join(root, "output");
    const fixture = fixtureSave();
    fixture.world_config.scene.objects.push({
      object_id: "obj_chr_xiaoqing",
      name: "小晴的杯子",
    });
    fixture.events[0]!.log_text = [
      "小晴記得 goal_xq_artbook、prp_0123456789、cnv_example",
      "以及 obj_chr_xiaoqing。",
    ].join(" ");
    Object.assign(fixture, {
      state: {
        run_id: "run_blind_fixture",
        goals: [{ goal_id: "goal_xq_artbook", text: "完成畫冊" }],
        conversation_id: "cnv_example",
        proposal_id: "prp_0123456789",
      },
    });
    await writeFile(inputPath, JSON.stringify(fixture), "utf8");

    await exportBlindMatch({
      inputPath,
      outputDirectory: output,
      fromTick: 100,
      hours: 1,
      viewers: 1,
      seed: "complete-token-seed",
    });

    const viewer = await readFile(join(output, "viewer-01.md"), "utf8");
    expect(viewer).toMatch(/[甲乙丙]的杯子/u);
    expect(viewer).not.toMatch(/(?:goal|prp|cnv)_[a-z0-9_]+|obj_[甲乙丙]/u);
    expect(() => assertNoIdentityLeaks(
      new Map([["viewer-01.md", "甲碰了 obj_乙。"]]),
      fixture.profiles,
    )).toThrow(/obj_乙/u);
  });

  it("resolves a location ID only to that location's display name", async () => {
    const root = await temporaryDirectory();
    const inputPath = join(root, "save.json");
    const output = join(root, "output");
    const fixture = fixtureSave();
    fixture.world_config.scene.locations.push({
      location_id: "loc_kitchen",
      name: "廚房",
    });
    fixture.world_config.scene.objects.push({
      object_id: "obj_fridge",
      location_id: "loc_kitchen",
      name: "冰箱",
    } as { object_id: string; location_id: string; name: string });
    Object.assign(fixture.world_config, {
      event_templates: [{
        template_id: "env_package_arrives",
        location_id: "loc_kitchen",
        label: "管理員通知有包裹",
      }],
    });
    fixture.events[2]!.log_text = "文文從 loc_kitchen 回來。";
    await writeFile(inputPath, JSON.stringify(fixture), "utf8");

    await exportBlindMatch({
      inputPath,
      outputDirectory: output,
      fromTick: 100,
      hours: 1,
      viewers: 1,
      seed: "primary-id-seed",
    });

    const viewer = await readFile(join(output, "viewer-01.md"), "utf8");
    expect(viewer).toContain("從 廚房 回來");
    expect(viewer).not.toContain("從 冰箱 回來");
    expect(viewer).not.toContain("從 管理員通知有包裹 回來");
  });

  it("preserves punctuation after contract-shaped ID tokens", async () => {
    const root = await temporaryDirectory();
    const inputPath = join(root, "save.json");
    const output = join(root, "output");
    const fixture = fixtureSave();
    fixture.world_config.scene.locations.push({
      location_id: "loc_kitchen",
      name: "廚房",
    });
    fixture.events[0]!.log_text = "Went to loc_kitchen. Then chr_xiaoqing.";
    await writeFile(inputPath, JSON.stringify(fixture), "utf8");

    await exportBlindMatch({
      inputPath,
      outputDirectory: output,
      fromTick: 100,
      hours: 1,
      viewers: 1,
      seed: "punctuation-seed",
    });

    const viewer = await readFile(join(output, "viewer-01.md"), "utf8");
    expect(viewer).toMatch(/Went to 廚房\. Then [甲乙丙]\./u);
  });

  it("removes ID-shaped text immediately following non-ASCII prose", async () => {
    const root = await temporaryDirectory();
    const inputPath = join(root, "save.json");
    const output = join(root, "output");
    const fixture = fixtureSave();
    fixture.events[0]!.log_text = "拿起obj_小晴。";
    await writeFile(inputPath, JSON.stringify(fixture), "utf8");

    await exportBlindMatch({
      inputPath,
      outputDirectory: output,
      fromTick: 100,
      hours: 1,
      viewers: 1,
      seed: "non-ascii-boundary-seed",
    });

    const viewer = await readFile(join(output, "viewer-01.md"), "utf8");
    expect(viewer).not.toContain("obj_");
  });

  it("rejects every contract ID prefix immediately following non-ASCII prose", () => {
    const profiles = fixtureSave().profiles;
    const contractIds = [
      "aff_x", "chr_x", "cnv_x", "cond_x", "dec_0123456789", "env_x",
      "evt_000001", "fact_x", "goal_x", "itm_x", "loc_x", "lt_.draft",
      "mem_x", "obj_小晴", "pp_x", "prp_0123456789", "pt_.draft",
      "req_0123456789", "rl_x", "rr_x", "rs_.draft", "rule_x",
      "run_0123456789", "sav_0123456789", "scn_x", "sec_x", "seed_x",
      "thr_x", "wld_x",
    ];

    for (const contractId of contractIds) {
      expect(() => assertNoIdentityLeaks(
        new Map([["viewer-01.md", `拿起${contractId}。`]]),
        profiles,
      ), contractId).toThrow(/viewer-01\.md/u);
    }
  });

  it("removes contract-valid dotted version IDs without consuming sentence punctuation", async () => {
    const root = await temporaryDirectory();
    const inputPath = join(root, "save.json");
    const output = join(root, "output");
    const fixture = fixtureSave();
    fixture.events[0]!.log_text = "Switched to pt_.draft. Then lt_.zh_tw. Finally rs_.m7.1.";
    await writeFile(inputPath, JSON.stringify(fixture), "utf8");

    await exportBlindMatch({
      inputPath,
      outputDirectory: output,
      fromTick: 100,
      hours: 1,
      viewers: 1,
      seed: "dotted-version-seed",
    });

    const viewer = await readFile(join(output, "viewer-01.md"), "utf8");
    expect(viewer).toContain("Switched to . Then . Finally .");
    expect(viewer).not.toMatch(/(?:pt|lt|rs)_/u);
  });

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

  it("refuses to mix a new export with files from an earlier export", async () => {
    const root = await temporaryDirectory();
    const inputPath = join(root, "save.json");
    const output = join(root, "output");
    await writeFile(inputPath, JSON.stringify(fixtureSave()), "utf8");
    await exportBlindMatch({
      inputPath,
      outputDirectory: output,
      fromTick: 100,
      hours: 1,
      viewers: 2,
      seed: "first-export",
    });

    await expect(exportBlindMatch({
      inputPath,
      outputDirectory: output,
      fromTick: 100,
      hours: 1,
      viewers: 1,
      seed: "second-export",
    })).rejects.toThrow(/已有.*匯出|已包含.*匯出/u);

    const answer = JSON.parse(await readFile(join(output, "answer-key.json"), "utf8"));
    expect(Object.keys(answer.viewers)).toEqual(["viewer-01", "viewer-02"]);
    expect(await readFile(join(output, "viewer-02.md"), "utf8")).toContain("匿名日常紀錄");
  });

  it("serializes overlapping exports with an exclusive output-directory lock", async () => {
    const root = await temporaryDirectory();
    const inputPath = join(root, "save.json");
    const output = join(root, "output");
    await writeFile(inputPath, JSON.stringify(fixtureSave()), "utf8");

    const results = await Promise.allSettled([
      exportBlindMatch({
        inputPath,
        outputDirectory: output,
        fromTick: 100,
        hours: 1,
        viewers: 1,
        seed: "overlap-one",
      }),
      exportBlindMatch({
        inputPath,
        outputDirectory: output,
        fromTick: 100,
        hours: 1,
        viewers: 2,
        seed: "overlap-two",
      }),
    ]);

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
    const answer = JSON.parse(await readFile(join(output, "answer-key.json"), "utf8"));
    const files = await readdir(output);
    const exportedViewerCount = Object.keys(answer.viewers).length;
    expect(files.filter((filename) => /^viewer-\d{2}\.md$/u.test(filename))).toHaveLength(
      exportedViewerCount,
    );
    expect(files).not.toContain(".blind-match-export.lock");
  });

  it("exempts only answer-key mapping values from identity checks", () => {
    const profiles = fixtureSave().profiles;
    const answerKey = {
      format_version: "blind-match.v1",
      input_file_hash: "sha256:test",
      window: { from_tick: 100, to_tick_exclusive: 160, hours: 1 },
      seed: "chr_xiaoqing",
      viewers: {
        "viewer-01": {
          甲: "chr_xiaoqing",
          乙: "chr_azhe",
          丙: "chr_wenwen",
        },
      },
    };

    expect(() => assertNoIdentityLeaks(
      new Map([["answer-key.json", JSON.stringify(answerKey)]]),
      profiles,
    )).toThrow(/answer-key\.json.*chr_xiaoqing/u);
  });

  it("masks validated answer mappings before both name and ID leak checks", () => {
    const profiles = structuredClone(fixtureSave().profiles);
    profiles[0]!.name = "xiaoqing";
    const answerKey = {
      format_version: "blind-match.v1",
      input_file_hash: "sha256:test",
      window: { from_tick: 100, to_tick_exclusive: 160, hours: 1 },
      seed: "safe-seed",
      viewers: {
        "viewer-01": {
          甲: "chr_xiaoqing",
          乙: "chr_azhe",
          丙: "chr_wenwen",
        },
      },
    };

    expect(() => assertNoIdentityLeaks(
      new Map([["answer-key.json", JSON.stringify(answerKey)]]),
      profiles,
    )).not.toThrow();

    expect(() => assertNoIdentityLeaks(
      new Map([[
        "answer-key.json",
        JSON.stringify({ ...answerKey, seed: "xiaoqing" }),
      ]]),
      profiles,
    )).toThrow(/answer-key\.json.*xiaoqing/u);
  });
});
