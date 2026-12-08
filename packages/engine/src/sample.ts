import type { CharacterProfile, PersonaSetup, WorldConfig, WorldState } from "@cog/contracts";

import { BUILT_IN_PERSONA_SETUP } from "./persona-content.js";
import { DEFAULT_CREATE_RULESET_VERSION, type RulesetVersion } from "./rulesets.js";
import { createEngineState, withStateHash } from "./state.js";
import type { EngineState } from "./types.js";

export type RoomKind = "bedroom" | "shared";

/** Versioned room semantics for the built-in apartment template. */
export const BUILT_IN_ROOM_KINDS = Object.freeze({
  "apt4.0": Object.freeze({
    sceneId: "scn_apartment",
    locations: Object.freeze<Record<string, RoomKind>>({
      loc_room_xiaoqing: "bedroom",
      loc_room_azhe: "bedroom",
      loc_room_wenwen: "bedroom",
      loc_bathroom: "shared",
      loc_hall: "shared",
      loc_genkan: "shared",
      loc_kitchen: "shared",
      loc_living: "shared",
    }),
  }),
});

export const BUILT_IN_WORLD_CONFIG = {
  "schema_version": "cog.v1",
  "world_id": "wld_taipei_apartment",
  "content_version": "apt4.0",
  "title": "三房公寓",
  "setting_summary": "現代台北，一間以兩格寬共用走廊串起三間臥室、唯一浴室、玄關、廚房與客廳的公寓。三位室友各自生活，也會在唯一冰箱、餐桌、走廊與南側雨窗附近相遇。",
  "world_rules": [
    { "rule_id": "rule_no_supernatural", "text": "這是現代台北的一間三房公寓，沒有超自然事件。", "locked": true },
    { "rule_id": "rule_fridge", "text": "冰箱裡的食物沒寫名字就算共用，但大家習慣先問一聲。", "locked": true }
  ],
  "scene": {
    "scene_id": "scn_apartment",
    "grid": {
      "width": 20,
      "height": 12,
      "blocked_tiles": [
        { "x": 1, "y": 0 }, { "x": 4, "y": 0 }, { "x": 6, "y": 0 }, { "x": 9, "y": 0 }, { "x": 11, "y": 0 }, { "x": 15, "y": 0 },
        { "x": 1, "y": 1 }, { "x": 4, "y": 1 }, { "x": 6, "y": 1 }, { "x": 9, "y": 1 }, { "x": 11, "y": 1 }, { "x": 15, "y": 1 }, { "x": 17, "y": 1 },
        { "x": 2, "y": 2 }, { "x": 4, "y": 2 }, { "x": 7, "y": 2 }, { "x": 9, "y": 2 }, { "x": 13, "y": 2 }, { "x": 15, "y": 2 },
        { "x": 4, "y": 3 }, { "x": 9, "y": 3 }, { "x": 15, "y": 3 },
        { "x": 0, "y": 4 }, { "x": 1, "y": 4 }, { "x": 3, "y": 4 }, { "x": 4, "y": 4 }, { "x": 5, "y": 4 }, { "x": 6, "y": 4 }, { "x": 8, "y": 4 }, { "x": 9, "y": 4 }, { "x": 10, "y": 4 }, { "x": 11, "y": 4 }, { "x": 13, "y": 4 }, { "x": 14, "y": 4 }, { "x": 15, "y": 4 }, { "x": 16, "y": 4 }, { "x": 18, "y": 4 }, { "x": 19, "y": 4 },
        { "x": 0, "y": 7 }, { "x": 1, "y": 7 }, { "x": 3, "y": 7 }, { "x": 4, "y": 7 }, { "x": 5, "y": 7 }, { "x": 6, "y": 7 }, { "x": 8, "y": 7 }, { "x": 9, "y": 7 }, { "x": 10, "y": 7 }, { "x": 11, "y": 7 }, { "x": 12, "y": 7 }, { "x": 13, "y": 7 }, { "x": 14, "y": 7 }, { "x": 16, "y": 7 }, { "x": 17, "y": 7 }, { "x": 18, "y": 7 }, { "x": 19, "y": 7 },
        { "x": 4, "y": 8 }, { "x": 11, "y": 8 },
        { "x": 2, "y": 9 }, { "x": 5, "y": 9 }, { "x": 18, "y": 9 },
        { "x": 4, "y": 10 }, { "x": 6, "y": 10 }, { "x": 8, "y": 10 }, { "x": 11, "y": 10 }, { "x": 15, "y": 10 },
        { "x": 4, "y": 11 }, { "x": 11, "y": 11 }, { "x": 16, "y": 11 }
      ]
    },
    "locations": [
      { "location_id": "loc_room_xiaoqing", "name": "小晴的房間", "bounds": { "x": 0, "y": 0, "w": 4, "h": 4 }, "connects_to": ["loc_hall"] },
      { "location_id": "loc_room_azhe", "name": "阿哲的房間", "bounds": { "x": 5, "y": 0, "w": 4, "h": 4 }, "connects_to": ["loc_hall"] },
      { "location_id": "loc_room_wenwen", "name": "文文的房間", "bounds": { "x": 10, "y": 0, "w": 5, "h": 4 }, "connects_to": ["loc_hall"] },
      { "location_id": "loc_bathroom", "name": "浴室", "bounds": { "x": 16, "y": 0, "w": 4, "h": 4 }, "connects_to": ["loc_hall"] },
      { "location_id": "loc_hall", "name": "走廊", "bounds": { "x": 0, "y": 5, "w": 20, "h": 2 }, "connects_to": ["loc_room_xiaoqing", "loc_room_azhe", "loc_room_wenwen", "loc_bathroom", "loc_genkan", "loc_kitchen", "loc_living"] },
      { "location_id": "loc_genkan", "name": "玄關", "bounds": { "x": 0, "y": 8, "w": 4, "h": 4 }, "connects_to": ["loc_hall", "loc_kitchen"] },
      { "location_id": "loc_kitchen", "name": "廚房", "bounds": { "x": 5, "y": 8, "w": 6, "h": 4 }, "connects_to": ["loc_hall", "loc_genkan", "loc_living"] },
      { "location_id": "loc_living", "name": "客廳", "bounds": { "x": 12, "y": 8, "w": 8, "h": 4 }, "connects_to": ["loc_hall", "loc_kitchen"] }
    ],
    "objects": [
      {
        "object_id": "obj_bed_xiaoqing", "name": "小晴的床", "location_id": "loc_room_xiaoqing", "tile": { "x": 1, "y": 1 },
        "affordances": [{ "affordance_id": "aff_sleep_xiaoqing", "label": "睡一下", "duration_ticks": 120, "capacity": 1, "effects": { "energy": -35 }, "interruptible": false, "animation_key": "sleep" }]
      },
      {
        "object_id": "obj_desk_xiaoqing", "name": "小晴的畫桌", "location_id": "loc_room_xiaoqing", "tile": { "x": 2, "y": 2 },
        "affordances": [{ "affordance_id": "aff_work_xiaoqing", "label": "畫稿", "duration_ticks": 45, "capacity": 1, "effects": { "energy": 6, "fun": -12 }, "interruptible": true, "animation_key": "work_desk" }]
      },
      {
        "object_id": "obj_bed_azhe", "name": "阿哲的床", "location_id": "loc_room_azhe", "tile": { "x": 6, "y": 1 },
        "affordances": [{ "affordance_id": "aff_sleep_azhe", "label": "睡一下", "duration_ticks": 120, "capacity": 1, "effects": { "energy": -35 }, "interruptible": false, "animation_key": "sleep" }]
      },
      {
        "object_id": "obj_desk_azhe", "name": "阿哲的電腦桌", "location_id": "loc_room_azhe", "tile": { "x": 7, "y": 2 },
        "affordances": [{ "affordance_id": "aff_work_azhe", "label": "寫程式", "duration_ticks": 45, "capacity": 1, "effects": { "energy": 6, "fun": -12 }, "interruptible": true, "animation_key": "work_desk" }]
      },
      {
        "object_id": "obj_bed_wenwen", "name": "文文的床", "location_id": "loc_room_wenwen", "tile": { "x": 11, "y": 1 },
        "affordances": [{ "affordance_id": "aff_sleep_wenwen", "label": "睡一下", "duration_ticks": 120, "capacity": 1, "effects": { "energy": -35 }, "interruptible": false, "animation_key": "sleep" }]
      },
      {
        "object_id": "obj_desk_wenwen", "name": "文文的閱讀桌", "location_id": "loc_room_wenwen", "tile": { "x": 13, "y": 2 },
        "affordances": [{ "affordance_id": "aff_work_wenwen", "label": "讀論文", "duration_ticks": 45, "capacity": 1, "effects": { "energy": 6, "fun": -12 }, "interruptible": true, "animation_key": "work_desk" }]
      },
      {
        "object_id": "obj_bath_sink", "name": "洗手台", "location_id": "loc_bathroom", "tile": { "x": 17, "y": 1 },
        "affordances": [{ "affordance_id": "aff_wash", "label": "梳洗", "duration_ticks": 8, "capacity": 1, "effects": { "energy": -4 }, "interruptible": true, "animation_key": "wash" }]
      },
      {
        "object_id": "obj_entry_bench", "name": "穿鞋椅", "location_id": "loc_genkan", "tile": { "x": 2, "y": 9 },
        "affordances": [{ "affordance_id": "aff_sit_entry", "label": "坐著換鞋", "duration_ticks": 10, "capacity": 2, "effects": { "energy": -3, "social": -3 }, "interruptible": true, "animation_key": "sit" }]
      },
      {
        "object_id": "obj_fridge", "name": "冰箱", "location_id": "loc_kitchen", "tile": { "x": 5, "y": 9 },
        "affordances": [{ "affordance_id": "aff_get_snack", "label": "拿點心", "duration_ticks": 2, "capacity": 1, "effects": { "hunger": -15 }, "interruptible": true, "animation_key": "open_fridge" }]
      },
      {
        "object_id": "obj_stove", "name": "瓦斯爐", "location_id": "loc_kitchen", "tile": { "x": 6, "y": 10 },
        "affordances": [{ "affordance_id": "aff_cook", "label": "煮東西", "duration_ticks": 15, "capacity": 1, "effects": { "hunger": -40, "fun": -5 }, "interruptible": true, "animation_key": "cook" }]
      },
      {
        "object_id": "obj_dining_table", "name": "餐桌", "location_id": "loc_kitchen", "tile": { "x": 8, "y": 10 },
        "affordances": [{ "affordance_id": "aff_share_table", "label": "一起吃東西", "duration_ticks": 20, "capacity": 4, "effects": { "hunger": -20, "social": -12 }, "interruptible": true, "animation_key": "sit" }]
      },
      {
        "object_id": "obj_sofa", "name": "沙發", "location_id": "loc_living", "tile": { "x": 15, "y": 10 },
        "affordances": [{ "affordance_id": "aff_sit", "label": "坐著休息", "duration_ticks": 20, "capacity": 3, "effects": { "energy": -10 }, "interruptible": true, "animation_key": "sit" }]
      },
      {
        "object_id": "obj_tv", "name": "電視", "location_id": "loc_living", "tile": { "x": 16, "y": 11 },
        "affordances": [{ "affordance_id": "aff_watch_tv", "label": "看電視", "duration_ticks": 30, "capacity": 3, "effects": { "fun": -30 }, "interruptible": true, "animation_key": "watch_screen" }]
      },
      {
        "object_id": "obj_rain_window", "name": "落地雨窗", "location_id": "loc_living", "tile": { "x": 18, "y": 9 },
        "affordances": [{ "affordance_id": "aff_watch_rain", "label": "靠窗看雨", "duration_ticks": 12, "capacity": 2, "effects": { "social": -4, "fun": -8 }, "interruptible": true, "animation_key": "idle" }]
      }
    ]
  },
  "items": [
    { "item_id": "itm_pudding", "name": "布丁", "tags": ["food", "sweet"], "consumable": true, "consume_effects": { "hunger": -10, "fun": -10 } },
    { "item_id": "itm_umbrella", "name": "雨傘", "tags": ["tool"], "consumable": false }
  ],
  "time": { "start_tick": 1080, "ticks_per_tile": 0.5 },
  "opening_situation": "週五晚上下起大雨，三個人都沒出門。冰箱裡有一個沒寫名字的布丁。",
  "initial_relationships": [
    { "from_id": "chr_xiaoqing", "to_id": "chr_azhe", "affinity": 45, "trust": 60, "familiarity": 70, "labels": ["roommate", "friend"], "last_change_event_ids": [] },
    { "from_id": "chr_azhe", "to_id": "chr_xiaoqing", "affinity": 40, "trust": 55, "familiarity": 70, "labels": ["roommate", "friend"], "last_change_event_ids": [] },
    { "from_id": "chr_xiaoqing", "to_id": "chr_wenwen", "affinity": 20, "trust": 30, "familiarity": 20, "labels": ["roommate"], "last_change_event_ids": [] },
    { "from_id": "chr_wenwen", "to_id": "chr_xiaoqing", "affinity": 25, "trust": 30, "familiarity": 20, "labels": ["roommate"], "last_change_event_ids": [] },
    { "from_id": "chr_azhe", "to_id": "chr_wenwen", "affinity": 35, "trust": 40, "familiarity": 25, "labels": ["roommate", "crush"], "last_change_event_ids": [] },
    { "from_id": "chr_wenwen", "to_id": "chr_azhe", "affinity": 20, "trust": 35, "familiarity": 25, "labels": ["roommate"], "last_change_event_ids": [] }
  ],
  "event_deck": [
    { "template_id": "env_power_flicker", "label": "停電幾分鐘", "weight": 10, "cooldown_ticks": 1440, "sets_flag": "power_off" },
    { "template_id": "env_package_arrives", "label": "管理員通知有包裹", "weight": 20, "cooldown_ticks": 720, "location_id": "loc_genkan" }
  ]
} as unknown as WorldConfig;

export const BUILT_IN_PROFILES = [
  {
    schema_version: "cog.v1", character_id: "chr_xiaoqing", profile_version: 2, name: "小晴",
    summary: "二十四歲的插畫接案者，和兩位室友合租。嘴硬心軟，怕麻煩別人，壓力大時會偷吃甜食。",
    traits: ["內向", "責任感強", "嘴硬", "怕衝突"], speech_style: "句子短，常用刪節號開頭；緊張時會先道歉再解釋。不用網路流行語。",
    backstory_facts: [
      { fact_id: "fact_xq_illustrator", text: "大學念視覺傳達，畢業後在家接案。" },
      { fact_id: "fact_xq_azhe_classmate", text: "和阿哲是高中同學，兩年前一起搬進來。" },
    ],
    long_term_goals: [
      { goal_id: "goal_xq_artbook", text: "年底前把個人畫冊做完。", priority: 1 },
      { goal_id: "goal_xq_speak_up", text: "學會直接說出自己的需要。", priority: 2 },
    ],
    hard_limits: ["不會對室友動手。", "不會拿別人的東西去賣。"], secrets: [],
    likes: ["甜點", "雨天", "深夜畫圖"], dislikes: ["被催稿", "大聲說話"], sprite_key: "xiaoqing_v1", locked: true,
  },
  {
    schema_version: "cog.v1", character_id: "chr_azhe", profile_version: 1, name: "阿哲",
    summary: "二十五歲的軟體工程師，作息規律，對家事分工很在意，暗戀文文但不敢說。",
    traits: ["直率", "急性子", "照顧人", "愛面子"], speech_style: "說話直接，生氣時用反問句；心情好時會開冷笑話。",
    backstory_facts: [{ fact_id: "fact_az_engineer", text: "在內湖上班的後端工程師。" }],
    long_term_goals: [{ goal_id: "goal_az_confess", text: "找到適當時機向文文表白。", priority: 1 }],
    hard_limits: ["不會偷看室友的手機或日記。"], secrets: [{ fact_id: "sec_azhe_likes_wenwen", text: "你喜歡文文。" }],
    likes: ["跑步", "整齊的廚房"], dislikes: ["水槽堆碗", "遲到"], sprite_key: "azhe_v1", locked: true,
  },
  {
    schema_version: "cog.v1", character_id: "chr_wenwen", profile_version: 1, name: "文文",
    summary: "二十三歲的研究生，三個月前才搬進來，說話溫和，常在客廳讀論文。",
    traits: ["溫和", "好奇", "怕寂寞"], speech_style: "語氣溫柔，句尾常加「欸」「吧」；不太會拒絕別人。",
    backstory_facts: [{ fact_id: "fact_ww_grad", text: "社會學研究所一年級，從台南上來。" }],
    long_term_goals: [{ goal_id: "goal_ww_belong", text: "和室友變成真正的朋友。", priority: 1 }],
    hard_limits: ["不會在背後說室友壞話。"], secrets: [], likes: ["布丁", "老電影"], dislikes: ["冷戰"],
    sprite_key: "wenwen_v1", locked: true,
  },
] as unknown as CharacterProfile[];

const BUILT_IN_CHARACTERS = [
  {
    character_id: "chr_xiaoqing", entity_version: 1, status: "active", location_id: "loc_room_xiaoqing",
    position: { x: 3, y: 3 }, current_action: null,
    needs: { hunger: 35, energy: 40, social: 50, fun: 40 },
    mood: { valence: 0, arousal: 40, label: "tired" }, inventory: [], short_term_intent: null, conversation_id: null,
  },
  {
    character_id: "chr_azhe", entity_version: 1, status: "active", location_id: "loc_room_azhe",
    position: { x: 8, y: 3 }, current_action: null,
    needs: { hunger: 50, energy: 30, social: 40, fun: 50 },
    mood: { valence: 10, arousal: 40, label: "calm" }, inventory: ["itm_umbrella"], short_term_intent: null, conversation_id: null,
  },
  {
    character_id: "chr_wenwen", entity_version: 1, status: "active", location_id: "loc_room_wenwen",
    position: { x: 12, y: 3 }, current_action: null,
    needs: { hunger: 30, energy: 35, social: 60, fun: 45 },
    mood: { valence: 5, arousal: 30, label: "calm" }, inventory: [], short_term_intent: null, conversation_id: null,
  },
] as unknown as WorldState["characters"];

export function createBuiltInSample(
  seed = "5f2c9a7e13b40d68",
  rulesetVersion: RulesetVersion = DEFAULT_CREATE_RULESET_VERSION,
  options: {
    readonly startTick?: number;
    readonly personaSetup?: PersonaSetup;
  } = {},
): EngineState {
  const worldConfig = options.startTick === undefined
    ? BUILT_IN_WORLD_CONFIG
    : {
        ...BUILT_IN_WORLD_CONFIG,
        time: { ...BUILT_IN_WORLD_CONFIG.time, start_tick: options.startTick },
      };
  const base = createEngineState({
    worldConfig,
    profiles: BUILT_IN_PROFILES,
    runId: "run_builtinsample",
    seed,
    characters: BUILT_IN_CHARACTERS,
    itemHolders: {
      itm_pudding: { kind: "object", id: "obj_fridge" },
      itm_umbrella: { kind: "character", id: "chr_azhe" },
    },
    itemOwners: { itm_pudding: "chr_wenwen", itm_umbrella: "chr_azhe" },
    weather: "rain",
    rulesetVersion,
    ...(rulesetVersion === "rs_m7.1"
      ? { personaSetup: options.personaSetup ?? BUILT_IN_PERSONA_SETUP }
      : {}),
  });
  const objects = base.world.objects.map((object) =>
    object.object_id === "obj_fridge"
      ? { ...object, flags: { contains_pudding: true } }
      : object);
  return withStateHash({ ...base, world: { ...base.world, objects } });
}
