#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, open, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LABELS = ["甲", "乙", "丙"];
const DEFAULT_HOURS = 10;
const DEFAULT_VIEWERS = 12;
const DEFAULT_SEED = "blind-match-v1";
const CONTRACT_ID_PREFIXES = [
  "aff", "chr", "cnv", "cond", "dec", "env", "evt", "fact", "goal",
  "itm", "loc", "lt", "mem", "obj", "pp", "prp", "pt", "req", "rl",
  "rr", "rs", "rule", "run", "sav", "scn", "sec", "seed", "thr", "wld",
];
const OPAQUE_ID_PREFIXES = new Set(["dec", "prp", "req", "run", "sav"]);
const NUMERIC_ID_PREFIXES = new Set(["evt"]);
const VERSIONED_ID_PREFIXES = new Set(["lt", "pt", "rs"]);
const CONTRACT_ID_VALUE_PATTERN = CONTRACT_ID_PREFIXES.map((prefix) => (
  prefix + "_" + (OPAQUE_ID_PREFIXES.has(prefix)
    ? "[0-9a-z]{10,32}"
    : NUMERIC_ID_PREFIXES.has(prefix)
      ? "[0-9]{6,12}"
      : VERSIONED_ID_PREFIXES.has(prefix)
        ? "[a-z0-9_.]{1,40}"
        : "[a-z0-9_]{1,40}")
)).join("|");
const CONTRACT_ID_TOKEN_PATTERN = CONTRACT_ID_PREFIXES.map((prefix) => {
  if (VERSIONED_ID_PREFIXES.has(prefix)) {
    return prefix + "_(?:"
      + "[a-z0-9_.]{1,40}(?=\\.(?![a-z0-9_.]))"
      + "|[a-z0-9_.]{1,40}(?![a-z0-9_.]))";
  }
  const suffix = OPAQUE_ID_PREFIXES.has(prefix)
    ? "[0-9a-z]{10,32}"
    : NUMERIC_ID_PREFIXES.has(prefix) ? "[0-9]{6,12}" : "[a-z0-9_]{1,40}";
  return prefix + "_" + suffix + "(?![a-z0-9_])";
}).join("|");
const SHAPED_ID_TOKEN_PATTERN = CONTRACT_ID_PREFIXES.map((prefix) => (
  VERSIONED_ID_PREFIXES.has(prefix)
    ? prefix + "_(?:"
      + "[\\p{L}\\p{N}_.]+(?=\\.(?![\\p{L}\\p{N}_.]))"
      + "|[\\p{L}\\p{N}_.]+)"
    : prefix + "_[\\p{L}\\p{N}_]+"
)).join("|");
const INTERNAL_ID_VALUE_PATTERN = new RegExp(
  "^(?:" + CONTRACT_ID_VALUE_PATTERN + ")$",
  "iu",
);
const INTERNAL_ID_TOKEN_PATTERN = new RegExp(
  "(?<![a-z0-9_])(?:" + CONTRACT_ID_TOKEN_PATTERN + ")",
  "giu",
);
const ID_SHAPED_PATTERN = new RegExp(
  "(?<![a-z0-9_])(?:" + SHAPED_ID_TOKEN_PATTERN
    + ")(?![\\p{L}\\p{N}_])",
  "giu",
);
const ID_PREFIX_PATTERN = new RegExp(
  "(?<![a-z0-9_])(?:" + CONTRACT_ID_PREFIXES.join("|") + ")_",
  "iu",
);
const ENTITY_COLLECTION_ID_KEYS = new Map([
  ["entities", "entity_id"],
  ["profiles", "character_id"],
  ["characters", "character_id"],
  ["items", "item_id"],
  ["objects", "object_id"],
  ["locations", "location_id"],
  ["goals", "goal_id"],
  ["facts", "fact_id"],
  ["conversations", "conversation_id"],
  ["proposals", "proposal_id"],
  ["decisions", "decision_id"],
  ["events", "event_id"],
  ["runs", "run_id"],
]);
const GENERATED_EXPORT_FILENAME_PATTERN = /^(?:answer-key\.json|cards\.md|viewer-\d{2}(?:-masked)?\.md)$/u;
const EXPORT_LOCK_FILENAME = ".blind-match-export.lock";

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertFiniteNumber(value, label) {
  if (!Number.isFinite(value)) throw new Error(`${label} 必須是有限數字。`);
}

function validateOptions({ fromTick, hours, viewers, seed }) {
  assertFiniteNumber(fromTick, "--from-tick");
  if (!Number.isSafeInteger(fromTick) || fromTick < 0) {
    throw new Error("--from-tick 必須是大於或等於 0 的整數。");
  }
  assertFiniteNumber(hours, "--hours");
  if (hours <= 0 || !Number.isSafeInteger(hours * 60)) {
    throw new Error("--hours 必須是能換算成整數分鐘的正數。");
  }
  if (!Number.isSafeInteger(viewers) || viewers <= 0) {
    throw new Error("--viewers 必須是正整數。");
  }
  if (typeof seed !== "string" || seed.length === 0) {
    throw new Error("--seed 不可為空字串。");
  }
}

function validateSnapshot(snapshot) {
  if (!isRecord(snapshot)) throw new Error("輸入檔不是 SaveSnapshot JSON 物件。");
  if (!Array.isArray(snapshot.profiles) || snapshot.profiles.length !== LABELS.length) {
    throw new Error("盲配匯出需要恰好三張角色卡。");
  }
  if (!Array.isArray(snapshot.events)) throw new Error("SaveSnapshot 缺少 events 陣列。");
  const ids = new Set();
  const names = new Set();
  for (const profile of snapshot.profiles) {
    if (!isRecord(profile)
        || typeof profile.character_id !== "string"
        || typeof profile.name !== "string"
        || profile.name.length === 0) {
      throw new Error("每張角色卡都必須有 character_id 與 name。");
    }
    if (ids.has(profile.character_id) || names.has(profile.name)) {
      throw new Error("角色卡的 character_id 與 name 必須各自唯一。");
    }
    ids.add(profile.character_id);
    names.add(profile.name);
  }
  return snapshot.profiles;
}

function hashHex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function permutations(values) {
  if (values.length <= 1) return [values];
  return values.flatMap((value, index) => permutations([
    ...values.slice(0, index),
    ...values.slice(index + 1),
  ]).map((tail) => [value, ...tail]));
}

function seededPermutationOrder(characterIds, seed) {
  return permutations(characterIds).map((permutation) => ({
    permutation,
    rank: hashHex(`${seed}\u0000${permutation.join("\u0000")}`),
  })).sort((left, right) => left.rank.localeCompare(right.rank)
    || left.permutation.join("\u0000").localeCompare(right.permutation.join("\u0000")))
    .map(({ permutation }) => permutation);
}

function collectSaveIds(value, result = new Set()) {
  if (typeof value === "string") {
    if (INTERNAL_ID_VALUE_PATTERN.test(value)) result.add(value);
    return result;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectSaveIds(entry, result);
    return result;
  }
  if (!isRecord(value)) return result;
  for (const entry of Object.values(value)) collectSaveIds(entry, result);
  return result;
}

function collectEntityNames(value, result = new Map()) {
  if (Array.isArray(value)) {
    for (const entry of value) collectEntityNames(entry, result);
    return result;
  }
  if (!isRecord(value)) return result;
  for (const [collectionName, idKey] of ENTITY_COLLECTION_ID_KEYS) {
    const collection = value[collectionName];
    if (!Array.isArray(collection)) continue;
    for (const entity of collection) {
      if (!isRecord(entity) || typeof entity[idKey] !== "string") continue;
      const displayName = typeof entity.name === "string"
        ? entity.name
        : typeof entity.label === "string" ? entity.label : null;
      if (displayName !== null) result.set(entity[idKey], displayName);
    }
  }
  for (const entry of Object.values(value)) collectEntityNames(entry, result);
  return result;
}

function replaceAllLiteral(value, needle, replacement) {
  return needle.length === 0 ? value : value.split(needle).join(replacement);
}

function characterNameReplacementPairs(profiles, replacementByCharacterId) {
  return profiles.map((profile) => {
    const replacement = replacementByCharacterId.get(profile.character_id);
    if (replacement === undefined) throw new Error("角色代號排列不完整。");
    return [profile.name, replacement];
  }).sort((left, right) => right[0].length - left[0].length);
}

function makeSanitizerContext(profiles, replacementByCharacterId, entityNames, saveIds) {
  const characterNamePairs = characterNameReplacementPairs(profiles, replacementByCharacterId);
  const idReplacementByToken = new Map([...saveIds].map((id) => [id, ""]));
  for (const profile of profiles) {
    const replacement = replacementByCharacterId.get(profile.character_id);
    if (replacement === undefined) throw new Error("角色代號排列不完整。");
    idReplacementByToken.set(profile.character_id, replacement);
  }
  for (const [id, displayName] of entityNames) {
    let neutralName = displayName;
    neutralName = neutralName.replace(INTERNAL_ID_TOKEN_PATTERN, "");
    for (const [needle, replacement] of characterNamePairs) {
      neutralName = replaceAllLiteral(neutralName, needle, replacement);
    }
    neutralName = neutralName.replace(ID_SHAPED_PATTERN, "").trim();
    idReplacementByToken.set(
      id,
      neutralName.length > 0 ? neutralName : "某個地方或物件",
    );
  }
  return {
    characterNamePairs,
    idReplacementByToken,
  };
}

function sanitizeText(value, context) {
  if (typeof value !== "string") return "";
  let sanitized = value.replace(/[\r\n\u2028\u2029]+/gu, " ");
  sanitized = sanitized.replace(INTERNAL_ID_TOKEN_PATTERN, (token) => (
    context.idReplacementByToken.get(token) ?? ""
  ));
  for (const [needle, replacement] of context.characterNamePairs) {
    sanitized = replaceAllLiteral(sanitized, needle, replacement);
  }
  return sanitized
    .replace(ID_SHAPED_PATTERN, "")
    .replace(/\s+/gu, " ")
    .replace(/\s+([，。！？；：、」』])/gu, "$1")
    .trim();
}

function hasReadableText(value) {
  return value.replace(/[\p{P}\p{S}\s]/gu, "").length > 0;
}

function formatTick(tick) {
  const day = Math.floor(tick / (24 * 60)) + 1;
  const minuteOfDay = tick % (24 * 60);
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  return `第${day}日 ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function payloadText(payload, key) {
  return isRecord(payload) && typeof payload[key] === "string" ? payload[key] : null;
}

function ambientText(payload) {
  if (!isRecord(payload) || !isRecord(payload.ambient_line)) return null;
  return typeof payload.ambient_line.text === "string" ? payload.ambient_line.text : null;
}

function formatEventLine(event, context, labelByCharacterId, includeAmbient) {
  if (!isRecord(event) || !Number.isSafeInteger(event.tick)) return null;
  const rawAmbient = ambientText(event.payload);
  let rawLog = typeof event.log_text === "string" ? event.log_text : "";
  if (!includeAmbient && rawAmbient !== null) {
    rawLog = replaceAllLiteral(rawLog, rawAmbient, "");
  }
  const logText = sanitizeText(rawLog, context);
  const utteranceText = event.type === "utterance"
    ? sanitizeText(payloadText(event.payload, "text") ?? "", context)
    : "";
  const resolvedAmbient = includeAmbient
    ? sanitizeText(rawAmbient ?? "", context)
    : "";
  const parts = [];
  if (hasReadableText(logText)) parts.push(logText);
  if (hasReadableText(utteranceText) && !logText.includes(utteranceText)) {
    parts.push(`台詞：「${utteranceText}」`);
  }
  if (hasReadableText(resolvedAmbient)) parts.push(`小反應：${resolvedAmbient}`);
  if (parts.length === 0) return null;

  const actorLabel = typeof event.actor_id === "string"
    ? labelByCharacterId.get(event.actor_id)
    : undefined;
  const actorPrefix = actorLabel === undefined ? "" : ` ${actorLabel}｜`;
  return `- [${formatTick(event.tick)}]${actorPrefix} ${parts.join(" ")}`;
}

function viewerDocument(events, context, labelByCharacterId, window, includeAmbient) {
  const lines = events.flatMap((event) => {
    const line = formatEventLine(event, context, labelByCharacterId, includeAmbient);
    return line === null ? [] : [line];
  });
  const variant = includeAmbient ? "含小反應" : "不含小反應";
  return [
    `# 匿名日常紀錄（${variant}）`,
    "",
    `觀察範圍：${formatTick(window.from_tick)} 至 ${formatTick(window.to_tick_exclusive)}（終點不含）`,
    "",
    ...lines,
    "",
  ].join("\n");
}

function cardField(value, context) {
  const values = Array.isArray(value) ? value : [value];
  const sanitized = values.flatMap((entry) => {
    const text = sanitizeText(entry, context);
    return hasReadableText(text) ? [text] : [];
  });
  return sanitized.length > 0 ? sanitized.join("、") : "未提供";
}

function cardsDocument(profiles, entityNames, saveIds) {
  const sections = profiles.map((profile, index) => {
    const neutralByCharacterId = new Map(profiles.map((candidate) => [
      candidate.character_id,
      candidate.character_id === profile.character_id ? "該角色" : "另一名角色",
    ]));
    const context = makeSanitizerContext(
      profiles,
      neutralByCharacterId,
      entityNames,
      saveIds,
    );
    return [
      `## 角色卡 ${index + 1}`,
      "",
      `- 摘要：${cardField(profile.summary, context)}`,
      `- 特質：${cardField(profile.traits, context)}`,
      `- 說話風格：${cardField(profile.speech_style, context)}`,
      `- 喜歡：${cardField(profile.likes, context)}`,
      `- 不喜歡：${cardField(profile.dislikes, context)}`,
    ].join("\n");
  });
  return ["# 匿名角色卡", "", ...sections.flatMap((section) => [section, ""])].join("\n");
}

export function assertNoIdentityLeaks(files, profiles) {
  for (const [filename, content] of files) {
    let scanned = content;
    if (filename === "answer-key.json") {
      let answerKey;
      try {
        answerKey = JSON.parse(content);
      } catch (error) {
        throw new Error(`answer-key.json 無法供自我檢查解析：${
          error instanceof Error ? error.message : String(error)
        }`);
      }
      const allowedCharacterIds = new Set(profiles.map((profile) => profile.character_id));
      if (isRecord(answerKey) && isRecord(answerKey.viewers)) {
        for (const mapping of Object.values(answerKey.viewers)) {
          if (!isRecord(mapping)) continue;
          for (const [label, characterId] of Object.entries(mapping)) {
            if (LABELS.includes(label) && typeof characterId === "string"
                && allowedCharacterIds.has(characterId)) {
              mapping[label] = "";
            }
          }
        }
      }
      scanned = JSON.stringify(answerKey);
    }
    for (const profile of profiles) {
      if (scanned.includes(profile.name)) {
        throw new Error(`${filename} 洩漏角色名稱：${profile.name}`);
      }
    }
    for (const profile of profiles) {
      if (scanned.includes(profile.character_id)) {
        throw new Error(`${filename} 洩漏角色 ID：${profile.character_id}`);
      }
    }
    const leakedToken = scanned.match(ID_SHAPED_PATTERN)?.[0]
      ?? scanned.match(ID_PREFIX_PATTERN)?.[0];
    if (leakedToken !== undefined) {
      throw new Error(`${filename} 留有 ID 形狀字串：${leakedToken}`);
    }
  }
}

async function assertOutputDirectoryHasNoExport(outputDirectory) {
  let entries;
  try {
    entries = await readdir(outputDirectory);
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return;
    throw error;
  }
  const existingExportFile = entries.find((entry) => (
    GENERATED_EXPORT_FILENAME_PATTERN.test(entry)
  ));
  if (existingExportFile !== undefined) {
    throw new Error(`輸出資料夾已包含先前的盲配匯出：${existingExportFile}`);
  }
}

async function acquireOutputDirectoryLock(outputDirectory) {
  await mkdir(outputDirectory, { recursive: true });
  const lockPath = resolve(outputDirectory, EXPORT_LOCK_FILENAME);
  try {
    return {
      handle: await open(lockPath, "wx"),
      path: lockPath,
    };
  } catch (error) {
    if (isRecord(error) && error.code === "EEXIST") {
      throw new Error("輸出資料夾正由另一個盲配匯出鎖定。");
    }
    throw error;
  }
}

async function releaseOutputDirectoryLock(lock) {
  try {
    await lock.handle.close();
  } finally {
    try {
      await unlink(lock.path);
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw error;
    }
  }
}

export async function exportBlindMatch({
  inputPath,
  outputDirectory,
  fromTick,
  hours = DEFAULT_HOURS,
  viewers = DEFAULT_VIEWERS,
  seed = DEFAULT_SEED,
}) {
  validateOptions({ fromTick, hours, viewers, seed });
  if (typeof inputPath !== "string" || inputPath.length === 0) {
    throw new Error("必須提供 SaveSnapshot JSON 路徑。");
  }
  if (typeof outputDirectory !== "string" || outputDirectory.length === 0) {
    throw new Error("必須提供輸出資料夾。");
  }

  const resolvedInputPath = resolve(inputPath);
  const resolvedOutputDirectory = resolve(outputDirectory);
  const inputBytes = await readFile(resolvedInputPath);
  let snapshot;
  try {
    snapshot = JSON.parse(inputBytes.toString("utf8").replace(/^\uFEFF/u, ""));
  } catch (error) {
    throw new Error(`無法解析 SaveSnapshot JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  const profiles = validateSnapshot(snapshot);
  const toTickExclusive = fromTick + hours * 60;
  const window = {
    from_tick: fromTick,
    to_tick_exclusive: toTickExclusive,
    hours,
  };
  const events = snapshot.events.filter((event) => isRecord(event)
      && Number.isSafeInteger(event.tick)
      && event.tick >= fromTick
      && event.tick < toTickExclusive)
    .sort((left, right) => left.tick - right.tick
      || (Number.isSafeInteger(left.seq) ? left.seq : 0)
        - (Number.isSafeInteger(right.seq) ? right.seq : 0));
  const saveIds = collectSaveIds(snapshot);
  const entityNames = collectEntityNames(snapshot);
  const characterIds = profiles.map((profile) => profile.character_id);
  const permutationOrder = seededPermutationOrder(characterIds, seed);
  const answerViewers = {};
  const outputs = new Map();

  outputs.set("cards.md", cardsDocument(profiles, entityNames, saveIds));
  for (let index = 0; index < viewers; index += 1) {
    const viewerId = `viewer-${String(index + 1).padStart(2, "0")}`;
    const permutation = permutationOrder[index % permutationOrder.length];
    const labelByCharacterId = new Map();
    const characterIdByLabel = {};
    for (let labelIndex = 0; labelIndex < LABELS.length; labelIndex += 1) {
      const label = LABELS[labelIndex];
      const characterId = permutation[labelIndex];
      labelByCharacterId.set(characterId, label);
      characterIdByLabel[label] = characterId;
    }
    const context = makeSanitizerContext(
      profiles,
      labelByCharacterId,
      entityNames,
      saveIds,
    );
    outputs.set(
      `${viewerId}.md`,
      viewerDocument(events, context, labelByCharacterId, window, true),
    );
    outputs.set(
      `${viewerId}-masked.md`,
      viewerDocument(events, context, labelByCharacterId, window, false),
    );
    answerViewers[viewerId] = characterIdByLabel;
  }

  const answerKey = {
    format_version: "blind-match.v1",
    input_file_hash: `sha256:${hashHex(inputBytes)}`,
    window,
    seed,
    viewers: answerViewers,
  };
  outputs.set("answer-key.json", `${JSON.stringify(answerKey, null, 2)}\n`);

  assertNoIdentityLeaks(outputs, profiles);
  const outputLock = await acquireOutputDirectoryLock(resolvedOutputDirectory);
  try {
    await assertOutputDirectoryHasNoExport(resolvedOutputDirectory);
    for (const [filename, content] of outputs) {
      await writeFile(resolve(resolvedOutputDirectory, filename), content, "utf8");
    }

    const writtenFiles = new Map();
    for (const filename of outputs.keys()) {
      writtenFiles.set(
        filename,
        await readFile(resolve(resolvedOutputDirectory, filename), "utf8"),
      );
    }
    assertNoIdentityLeaks(writtenFiles, profiles);

    return {
      outputDirectory: resolvedOutputDirectory,
      files: [...outputs.keys()],
      answerKey,
    };
  } finally {
    await releaseOutputDirectoryLock(outputLock);
  }
}

const HELP_TEXT = `用法：
  node tools/blind-match/export.mjs <save.json> --from-tick <tick> [選項]

選項：
  --output <資料夾>   輸出資料夾；預設在輸入檔旁建立 <檔名>-blind-match
  --hours <小時>      觀察長度，預設 10
  --viewers <人數>    匯出份數，預設 12
  --seed <字串>       排列種子，預設 blind-match-v1
  --help              顯示說明
`;

function takeOptionValue(argv, index, inlineValue, optionName) {
  if (inlineValue !== undefined) return { value: inlineValue, nextIndex: index };
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${optionName} 缺少值。`);
  }
  return { value, nextIndex: index + 1 };
}

export function parseCliArguments(argv) {
  const positional = [];
  let fromTick;
  let hours = DEFAULT_HOURS;
  let viewers = DEFAULT_VIEWERS;
  let seed = DEFAULT_SEED;
  let outputDirectory;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") return { help: true };
    if (!argument.startsWith("--")) {
      positional.push(argument);
      continue;
    }
    const equalsIndex = argument.indexOf("=");
    const optionName = equalsIndex === -1 ? argument : argument.slice(0, equalsIndex);
    const inlineValue = equalsIndex === -1 ? undefined : argument.slice(equalsIndex + 1);
    const taken = takeOptionValue(argv, index, inlineValue, optionName);
    index = taken.nextIndex;
    switch (optionName) {
      case "--from-tick":
        fromTick = Number(taken.value);
        break;
      case "--hours":
        hours = Number(taken.value);
        break;
      case "--viewers":
        viewers = Number(taken.value);
        break;
      case "--seed":
        seed = taken.value;
        break;
      case "--output":
      case "--out":
      case "--output-dir":
      case "--out-dir":
        outputDirectory = taken.value;
        break;
      default:
        throw new Error(`未知選項：${optionName}`);
    }
  }

  if (positional.length === 0 || positional.length > 2) {
    throw new Error("請提供一個 SaveSnapshot JSON 路徑，並可選擇提供輸出資料夾。");
  }
  if (fromTick === undefined) throw new Error("缺少必要選項 --from-tick。");
  if (positional[1] !== undefined && outputDirectory !== undefined) {
    throw new Error("輸出資料夾不可同時使用位置參數與 --output 指定。");
  }
  const inputPath = positional[0];
  const resolvedDefaultOutput = resolve(
    dirname(inputPath),
    `${basename(inputPath, extname(inputPath))}-blind-match`,
  );
  return {
    help: false,
    inputPath,
    outputDirectory: positional[1] ?? outputDirectory ?? resolvedDefaultOutput,
    fromTick,
    hours,
    viewers,
    seed,
  };
}

async function main() {
  const options = parseCliArguments(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }
  const result = await exportBlindMatch(options);
  process.stdout.write(`已輸出 ${result.files.length} 個檔案到 ${result.outputDirectory}\n`);
}

const invokedPath = process.argv[1] === undefined ? null : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
