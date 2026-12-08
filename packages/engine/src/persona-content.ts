import type {
  CharacterProfile,
  OpeningHook,
  PersonaPack,
  PersonaParams,
  PersonaSetup,
  WorldConfig,
} from "@cog/contracts";

import { canonicalJson, sha256, type CanonicalJsonValue } from "./hash.js";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
/**
 * Approved card-to-value rationale (kept out of runtime content):
 *
 * chr_xiaoqing
 * - schedule_shift: likes 明列「深夜畫圖」；正值代表夜貓，因此採用最高正向偏移。
 * - need_weight.hunger: summary 只寫她在「壓力大時」會偷吃甜食，未顯示平時更優先進食，故維持中性。
 * - need_weight.energy: likes 的「深夜畫圖」已由作息偏移表達，角色卡未顯示她較少或較常優先休息，故維持中性。
 * - need_weight.social: traits 的「內向」「怕衝突」與 summary 的「怕麻煩別人」支持她較少把社交放在前面。
 * - need_weight.fun: 卡上的「甜點」「雨天」「深夜畫圖」是具體喜好，未交代整體娛樂優先度，取中性。
 * - entertainment_pref.watch_tv: 卡上喜好是「甜點」「雨天」「深夜畫圖」，沒有寫到電視，取中性。
 * - entertainment_pref.desk_work: backstory_facts 寫她畢業後在家接案，likes 又明列「深夜畫圖」，故給最高偏好。
 * - entertainment_pref.watch_rain: likes 明列「雨天」，故給最高偏好。
 * - sociability: traits 的「內向」「怕衝突」與 summary 的「怕麻煩別人」都支持她偏好避開人多處。
 * - boredom_rate: traits 的「責任感強」未交代她對同一娛樂的厭倦速度，故維持中性。
 * - greeting_style: traits 的「內向」與 speech_style 的「句子短」支持以短暫目光招呼。
 *
 * chr_azhe
 * - schedule_shift: summary 寫他「作息規律」，但未指明早睡或晚睡，故維持中性。
 * - need_weight.hunger: likes 的「整齊的廚房」未顯示進食需求強弱，故維持中性。
 * - need_weight.energy: likes 的「跑步」與 summary 的「作息規律」未顯示他會更優先休息，故維持中性。
 * - need_weight.social: traits 的「照顧人」支持他略常把與人互動放在前面。
 * - need_weight.fun: likes 的「跑步」是明確興趣，未顯示他會更優先滿足娛樂需求，故維持中性。
 * - entertainment_pref.watch_tv: 卡上喜好是「跑步」「整齊的廚房」，沒有寫到電視，取中性。
 * - entertainment_pref.desk_work: 卡寫「在內湖上班的後端工程師。」桌前活動取自其職業背景，娛樂權重略高是主持席的設定。
 * - entertainment_pref.watch_rain: 卡上喜好是「跑步」「整齊的廚房」，沒有寫到看雨，取中性。
 * - sociability: traits 的「直率」「照顧人」支持他略偏好有人在場。
 * - boredom_rate: 角色卡列「急性子」。主持席以娛樂耐受累積略快來表現這項特質。
 * - greeting_style: traits 的「直率」與 speech_style 的「說話直接」支持直接出聲招呼。
 *
 * chr_wenwen
 * - schedule_shift: 卡寫她「常在客廳讀論文」，也是「社會學研究所一年級」的研究生，沒有寫到早睡或晚睡，取中性。
 * - need_weight.hunger: likes 的「布丁」只說明口味，未顯示她更優先進食，故維持中性。
 * - need_weight.energy: 卡寫她「常在客廳讀論文」，未交代休息的優先度，取中性。
 * - need_weight.social: traits 明列「怕寂寞」，long_term_goals 又是和室友成為真正的朋友，故給最高權重。
 * - need_weight.fun: traits 的「好奇」與 likes 的「老電影」能說明偏好，未顯示她更優先滿足娛樂需求，故維持中性。
 * - entertainment_pref.watch_tv: likes 明列「老電影」，故給最高電視偏好。
 * - entertainment_pref.desk_work: summary 的「常在客廳讀論文」描述課業習慣，未寫她把桌前活動當消遣，故維持中性。
 * - entertainment_pref.watch_rain: 卡上喜好是「布丁」「老電影」，沒有寫到看雨，取中性。
 * - sociability: traits 的「怕寂寞」與成為室友真正朋友的 long_term_goals 都支持明顯偏好有人在場。
 * - boredom_rate: traits 的「好奇」未交代她對同一娛樂的厭倦速度，故維持中性。
 * - greeting_style: traits 的「溫和」與 speech_style 的「語氣溫柔」支持友善揮手。
 */

const APPROVED_JSON = [
  {
    "character_id": "chr_xiaoqing",
    "pack_id": "pp_xq_v1",
    "pack_version": 1,
    "for_profile_version": 2,
    "params": {
      "schedule_shift": 2,
      "need_weight": {
        "hunger": 0,
        "energy": 0,
        "social": -2,
        "fun": 0
      },
      "entertainment_pref": {
        "watch_tv": 0,
        "desk_work": 2,
        "watch_rain": 2
      },
      "sociability": -2,
      "boredom_rate": 0,
      "greeting_style": "glance"
    },
    "reactions": {
      "brush_past_stranger": [
        {
          "line_id": "rl_xq_01",
          "text": "短短瞥了一眼，立刻垂下視線。"
        },
        {
          "line_id": "rl_xq_02",
          "text": "微微縮肩，側身讓出空間。"
        },
        {
          "line_id": "rl_xq_03",
          "text": "腳步放輕，低頭擦身而過。"
        }
      ],
      "brush_past_familiar": [
        {
          "line_id": "rl_xq_04",
          "text": "目光落在{name}身上，多停了一拍。"
        },
        {
          "line_id": "rl_xq_05",
          "text": "走過兩步，才從肩後瞥了一眼。"
        },
        {
          "line_id": "rl_xq_06",
          "text": "肩並肩走了半步，才說完短短一句。"
        }
      ],
      "same_table_stranger": [
        {
          "line_id": "rl_xq_07",
          "text": "膝蓋併緊，身子慢慢往後挪。"
        },
        {
          "line_id": "rl_xq_08",
          "text": "手肘一縮，給旁邊空出位置。"
        },
        {
          "line_id": "rl_xq_09",
          "text": "嘴唇張了張，又低頭吃了一小口。"
        }
      ],
      "same_table_familiar": [
        {
          "line_id": "rl_xq_10",
          "text": "含著一口沒嚥，兩頰慢慢鼓起。"
        },
        {
          "line_id": "rl_xq_11",
          "text": "身子往旁挪，臉仍朝著前面。"
        },
        {
          "line_id": "rl_xq_12",
          "text": "朝{name}看了幾秒，指尖慢慢交疊。"
        }
      ],
      "greeted_stranger": [
        {
          "line_id": "rl_xq_13",
          "text": "肩頭一縮，嘴唇動了兩下才張開。"
        },
        {
          "line_id": "rl_xq_14",
          "text": "兩腳慢慢靠攏，手指蜷回掌心。"
        },
        {
          "line_id": "rl_xq_15",
          "text": "下巴微收，過了片刻才轉過臉。"
        }
      ],
      "greeted_familiar": [
        {
          "line_id": "rl_xq_16",
          "text": "抿住笑，隔了一拍才抬眼。"
        },
        {
          "line_id": "rl_xq_17",
          "text": "原本繃著的肩，一邊先落了下來。"
        },
        {
          "line_id": "rl_xq_18",
          "text": "對上{name}視線後，慢慢眨了一下眼。"
        }
      ],
      "someone_left": [
        {
          "line_id": "rl_xq_19",
          "text": "目送{name}離開，雙臂貼回身側。"
        },
        {
          "line_id": "rl_xq_20",
          "text": "手抬到一半，人已經側過身。"
        },
        {
          "line_id": "rl_xq_21",
          "text": "腳尖停住，{name}走遠後才邁步。"
        }
      ],
      "came_home": [
        {
          "line_id": "rl_xq_22",
          "text": "朝{name}轉去，腳步先停了半拍。"
        },
        {
          "line_id": "rl_xq_23",
          "text": "站著沒動，過了一會兒才側過身。"
        },
        {
          "line_id": "rl_xq_24",
          "text": "目光跟著{name}，腳步挪近半步。"
        }
      ],
      "alone": [
        {
          "line_id": "rl_xq_25",
          "text": "食指在掌心勾出一道弧線。"
        },
        {
          "line_id": "rl_xq_26",
          "text": "十指交扣，慢慢轉了轉手腕。"
        },
        {
          "line_id": "rl_xq_27",
          "text": "膝蓋抱近身前，又慢慢放開。"
        },
        {
          "line_id": "rl_xq_28",
          "text": "伸展十指，逐根屈伸一遍。"
        },
        {
          "line_id": "rl_xq_29",
          "text": "抬起手比了比寬窄，又縮小一點。"
        },
        {
          "line_id": "rl_xq_30",
          "text": "揉了揉眼睛，連著眨了幾下。"
        }
      ]
    }
  },
  {
    "character_id": "chr_azhe",
    "pack_id": "pp_az_v1",
    "pack_version": 1,
    "for_profile_version": 1,
    "params": {
      "schedule_shift": 0,
      "need_weight": {
        "hunger": 0,
        "energy": 0,
        "social": 1,
        "fun": 0
      },
      "entertainment_pref": {
        "watch_tv": 0,
        "desk_work": 1,
        "watch_rain": 0
      },
      "sociability": 1,
      "boredom_rate": 1,
      "greeting_style": "verbal"
    },
    "reactions": {
      "brush_past_stranger": [
        {
          "line_id": "rl_az_01",
          "text": "擦身便一拍胸口，朝對方點了頭。"
        },
        {
          "line_id": "rl_az_02",
          "text": "跨開一步，攤掌讓對方先過。"
        },
        {
          "line_id": "rl_az_03",
          "text": "張口招呼了一聲，步子沒慢下來。"
        }
      ],
      "brush_past_familiar": [
        {
          "line_id": "rl_az_04",
          "text": "擦肩時喊了聲{name}，尾音拉長。"
        },
        {
          "line_id": "rl_az_05",
          "text": "朝{name}喊了一聲，大步往前走。"
        },
        {
          "line_id": "rl_az_06",
          "text": "倒走兩步，朝{name}咧嘴一笑。"
        }
      ],
      "same_table_stranger": [
        {
          "line_id": "rl_az_07",
          "text": "坐定便開吃，背脊挺得筆直。"
        },
        {
          "line_id": "rl_az_08",
          "text": "嘴裡還嚼著，手已朝空位一指。"
        },
        {
          "line_id": "rl_az_09",
          "text": "一坐下就張口招呼同桌的人。"
        }
      ],
      "same_table_familiar": [
        {
          "line_id": "rl_az_10",
          "text": "朝{name}一抬下巴，接著大口吃。"
        },
        {
          "line_id": "rl_az_11",
          "text": "五指併攏，往自己這側一招。"
        },
        {
          "line_id": "rl_az_12",
          "text": "揚眉一笑，拇指朝身旁點了點。"
        }
      ],
      "greeted_stranger": [
        {
          "line_id": "rl_az_13",
          "text": "腳跟一旋，整條手臂便舉高。"
        },
        {
          "line_id": "rl_az_14",
          "text": "猛地站定，兩腳正對著對方。"
        },
        {
          "line_id": "rl_az_15",
          "text": "腳下一頓，轉頭就張口應聲。"
        }
      ],
      "greeted_familiar": [
        {
          "line_id": "rl_az_16",
          "text": "嘴一張就應了聲，眉毛跟著挑高。"
        },
        {
          "line_id": "rl_az_17",
          "text": "朝{name}伸直手臂，掌心往上一翻。"
        },
        {
          "line_id": "rl_az_18",
          "text": "幾步奔到{name}跟前，咧嘴站定。"
        }
      ],
      "someone_left": [
        {
          "line_id": "rl_az_19",
          "text": "站在原地，拇指往上一豎。"
        },
        {
          "line_id": "rl_az_20",
          "text": "三步併兩步，追上去揮了下手。"
        },
        {
          "line_id": "rl_az_21",
          "text": "朝遠去的{name}攏手張口。"
        }
      ],
      "came_home": [
        {
          "line_id": "rl_az_22",
          "text": "跨出一大步，迎面喊了聲{name}。"
        },
        {
          "line_id": "rl_az_23",
          "text": "一拍大腿，側身伸手朝裡一請。"
        },
        {
          "line_id": "rl_az_24",
          "text": "繞到{name}面前，雙手往腰上一叉。"
        }
      ],
      "alone": [
        {
          "line_id": "rl_az_25",
          "text": "雙腳快速開合，連著跳了幾次。"
        },
        {
          "line_id": "rl_az_26",
          "text": "左右轉肩，再輪流繃直腳背。"
        },
        {
          "line_id": "rl_az_27",
          "text": "屈膝弓步，再甩動兩下手臂。"
        },
        {
          "line_id": "rl_az_28",
          "text": "交替提膝，越抬越快。"
        },
        {
          "line_id": "rl_az_29",
          "text": "大步折返，越走越快。"
        },
        {
          "line_id": "rl_az_30",
          "text": "雙臂往外甩開，再用力收回。"
        }
      ]
    }
  },
  {
    "character_id": "chr_wenwen",
    "pack_id": "pp_ww_v1",
    "pack_version": 1,
    "for_profile_version": 1,
    "params": {
      "schedule_shift": 0,
      "need_weight": {
        "hunger": 0,
        "energy": 0,
        "social": 2,
        "fun": 0
      },
      "entertainment_pref": {
        "watch_tv": 2,
        "desk_work": 0,
        "watch_rain": 0
      },
      "sociability": 2,
      "boredom_rate": 0,
      "greeting_style": "wave"
    },
    "reactions": {
      "brush_past_stranger": [
        {
          "line_id": "rl_ww_01",
          "text": "輕輕揮了下手，接著偏頭張望。"
        },
        {
          "line_id": "rl_ww_02",
          "text": "笑了一下，走過去還回頭看。"
        },
        {
          "line_id": "rl_ww_03",
          "text": "歪頭露出一邊耳朵，腳步放慢。"
        }
      ],
      "brush_past_familiar": [
        {
          "line_id": "rl_ww_04",
          "text": "放慢腳步，笑著挨近{name}。"
        },
        {
          "line_id": "rl_ww_05",
          "text": "經過{name}時，身子靠近又退開。"
        },
        {
          "line_id": "rl_ww_06",
          "text": "向{name}伸出手，笑著在半空一停。"
        }
      ],
      "same_table_stranger": [
        {
          "line_id": "rl_ww_07",
          "text": "身子朝前傾，小口吃著又張望。"
        },
        {
          "line_id": "rl_ww_08",
          "text": "嚥下一口，眼睛朝對面左右移動。"
        },
        {
          "line_id": "rl_ww_09",
          "text": "下巴支在手上，偏頭看向對面。"
        }
      ],
      "same_table_familiar": [
        {
          "line_id": "rl_ww_10",
          "text": "嚥下這一口，側過耳朵湊近。"
        },
        {
          "line_id": "rl_ww_11",
          "text": "笑到一半，趕緊嚥下嘴裡那口。"
        },
        {
          "line_id": "rl_ww_12",
          "text": "望著{name}，腦袋往旁偏了一點。"
        }
      ],
      "greeted_stranger": [
        {
          "line_id": "rl_ww_13",
          "text": "手抬到肩頭，五指輕輕動了動。"
        },
        {
          "line_id": "rl_ww_14",
          "text": "手掌貼到耳後，笑著湊近些。"
        },
        {
          "line_id": "rl_ww_15",
          "text": "轉身朝對方靠近，兩手收在身後。"
        }
      ],
      "greeted_familiar": [
        {
          "line_id": "rl_ww_16",
          "text": "朝{name}連揮兩下，腦袋跟著偏了偏。"
        },
        {
          "line_id": "rl_ww_17",
          "text": "雙手背到身後，笑著應了一聲。"
        },
        {
          "line_id": "rl_ww_18",
          "text": "先笑出了聲，才張口回應。"
        }
      ],
      "someone_left": [
        {
          "line_id": "rl_ww_19",
          "text": "目送{name}時，手指在頰邊輕點。"
        },
        {
          "line_id": "rl_ww_20",
          "text": "跟著走了幾步，停下來揮手。"
        },
        {
          "line_id": "rl_ww_21",
          "text": "停在原地，兩手交握再放下。"
        }
      ],
      "came_home": [
        {
          "line_id": "rl_ww_22",
          "text": "跟到{name}身側，仰臉一笑。"
        },
        {
          "line_id": "rl_ww_23",
          "text": "繞到{name}一側，偏頭上下看了看。"
        },
        {
          "line_id": "rl_ww_24",
          "text": "朝{name}張開雙臂，身子左右晃晃。"
        }
      ],
      "alone": [
        {
          "line_id": "rl_ww_25",
          "text": "歪著頭，目光慢慢繞了一整圈。"
        },
        {
          "line_id": "rl_ww_26",
          "text": "睜一隻眼閉一隻眼，換邊再看。"
        },
        {
          "line_id": "rl_ww_27",
          "text": "踮起腳尖，伸長脖子往前看。"
        },
        {
          "line_id": "rl_ww_28",
          "text": "肩膀一高一低，腦袋跟著搖晃。"
        },
        {
          "line_id": "rl_ww_29",
          "text": "輕輕搓了搓手，又把十指鬆開。"
        },
        {
          "line_id": "rl_ww_30",
          "text": "雙手圈成方框，從框裡望出去。"
        }
      ]
    }
  }
];
const RAW_BUILT_IN_PERSONA_PACKS = APPROVED_JSON as unknown as readonly PersonaPack[];

export const BUILT_IN_OPENING_HOOK = Object.freeze<OpeningHook>({
  template_id: "env_package_arrives",
  due_within_ticks: 30,
});

export function openingHookForWorld(
  worldConfig: Pick<WorldConfig, "world_id" | "scene">,
): OpeningHook | null {
  return worldConfig.world_id === "wld_taipei_apartment" &&
      worldConfig.scene.scene_id === "scn_apartment"
    ? clone(BUILT_IN_OPENING_HOOK)
    : null;
}

export function personaContentHash(
  content: Pick<PersonaSetup, "packs" | "opening_hook">,
): string {
  return "sha256:" + sha256(canonicalJson({
    packs: content.packs,
    opening_hook: content.opening_hook,
  } as unknown as CanonicalJsonValue));
}

function packsTuple(packs: readonly PersonaPack[]): PersonaSetup["packs"] {
  return clone(packs) as PersonaSetup["packs"];
}

export function createPersonaSetup(
  packs: readonly PersonaPack[],
  openingHook: OpeningHook | null,
): PersonaSetup {
  const content = {
    packs: packsTuple(packs),
    opening_hook: openingHook === null ? null : clone(openingHook),
  };
  return {
    setup_version: "persona_setup.v1",
    ...content,
    content_hash: personaContentHash(content),
  };
}

export const BUILT_IN_PERSONA_PACKS = Object.freeze(
  clone(RAW_BUILT_IN_PERSONA_PACKS),
) as readonly PersonaPack[];

export const BUILT_IN_PERSONA_PACKS_BY_KEY = Object.freeze(Object.fromEntries(
  BUILT_IN_PERSONA_PACKS.map((pack) => [
    pack.character_id + "@" + String(pack.for_profile_version),
    pack,
  ]),
)) as Readonly<Record<string, PersonaPack>>;

export const BUILT_IN_PERSONA_SETUP = Object.freeze(createPersonaSetup(
  BUILT_IN_PERSONA_PACKS,
  BUILT_IN_OPENING_HOOK,
));

export const NEUTRAL_PERSONA_PARAMS = Object.freeze<PersonaParams>({
  schedule_shift: 0,
  need_weight: { hunger: 0, energy: 0, social: 0, fun: 0 },
  entertainment_pref: { watch_tv: 0, desk_work: 0, watch_rain: 0 },
  sociability: 0,
  boredom_rate: 0,
  greeting_style: "nod",
});

export function neutralPersonaSetup(setup: PersonaSetup): PersonaSetup {
  return createPersonaSetup(
    setup.packs.map((pack) => ({
      ...clone(pack),
      params: clone(NEUTRAL_PERSONA_PARAMS),
    })),
    setup.opening_hook,
  );
}

export function personaSetupForProfiles(
  profiles: readonly CharacterProfile[],
  openingHook: OpeningHook | null = null,
): PersonaSetup {
  const packs = profiles.flatMap((profile) => {
    const pack = BUILT_IN_PERSONA_PACKS_BY_KEY[
      profile.character_id + "@" + String(profile.profile_version)
    ];
    return pack === undefined ? [] : [pack];
  });
  return createPersonaSetup(packs, openingHook);
}
