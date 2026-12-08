// M9 草案的範例檢查：不是匯入器。只確認 docs/m9/examples/ 的正反例和草案說的一樣。
// 從 repo 根目錄執行（和 apps/server 的 dev 指令用同一個 TypeScript 載入器）：
//   node --experimental-transform-types --experimental-loader ./apps/server/scripts/typescript-loader.mjs docs/m9/check-examples.mjs
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateContract, validatorFor } from "@cog/contracts";
import { BUILT_IN_WORLD_CONFIG } from "@cog/engine";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "examples");
const load = (name) => JSON.parse(readFileSync(path.join(dir, name), "utf8"));

/** 契約檢查：世界一次、每張卡一次。回傳錯誤字串陣列。 */
function contractErrors(run) {
  const errors = [];
  if (!validateContract("WorldConfig", run.world_config)) {
    errors.push(...validatorFor("WorldConfig").errors.map((e) => `WorldConfig ${e.instancePath} ${e.message}`));
  }
  run.profiles.forEach((profile, i) => {
    if (!validateContract("CharacterProfile", profile)) {
      errors.push(...validatorFor("CharacterProfile").errors.map((e) => `profiles[${i}] ${e.instancePath} ${e.message}`));
    }
  });
  return errors;
}

/** 交叉核對：契約管不到的引用。 */
function crossErrors(run, envelope) {
  const errors = [];
  const ids = new Set(run.profiles.map((p) => p.character_id));
  if (ids.size !== run.profiles.length) errors.push("character_id 重複");
  const facts = run.profiles.flatMap((p) => [...p.backstory_facts, ...p.secrets].map((f) => f.fact_id));
  if (new Set(facts).size !== facts.length) errors.push("fact_id 重複");
  for (const r of run.world_config.initial_relationships) {
    for (const end of [r.from_id, r.to_id]) if (!ids.has(end)) errors.push(`關係引用不存在的角色 ${end}`);
    if (r.from_id === r.to_id) errors.push(`關係指向自己 ${r.from_id}`);
  }
  const t = BUILT_IN_WORLD_CONFIG;
  const wc = run.world_config;
  if (wc.content_version !== t.content_version) errors.push(`content_version 必須沿用範本 ${t.content_version}`);
  if (JSON.stringify(wc.scene.grid) !== JSON.stringify(t.scene.grid)) errors.push("scene.grid 必須和範本相同");
  const ids2 = (xs, k) => xs.map((x) => x[k]).join(",");
  if (ids2(wc.scene.locations, "location_id") !== ids2(t.scene.locations, "location_id")) errors.push("地點 ID 必須和範本相同");
  if (ids2(wc.scene.objects, "object_id") !== ids2(t.scene.objects, "object_id")) errors.push("物件 ID 必須和範本相同");
  if (envelope?.room_assignment) {
    const assignment = envelope.room_assignment;
    const locations = new Set(wc.scene.locations.map((l) => l.location_id));
    const rooms = Object.values(assignment);
    if (new Set(rooms).size !== rooms.length) errors.push("兩個角色分到同一間房");
    for (const [id, room] of Object.entries(assignment)) {
      if (!ids.has(id)) errors.push(`room_assignment 引用不存在的角色 ${id}`);
      if (!locations.has(room)) errors.push(`room_assignment 指到不存在的房間 ${room}`);
      else if (!room.startsWith("loc_room_")) errors.push(`room_assignment 指到的不是臥室 ${room}`);
    }
    for (const id of ids) if (!(id in assignment)) errors.push(`角色 ${id} 沒有分到房間`);
  }
  return errors;
}

let failed = 0;
const report = (ok, label, detail) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `\n      ${detail}` : ""}`);
};

const envelope = load("oc-import.example.json");
const c1 = contractErrors(envelope.run_request);
const x1 = crossErrors(envelope.run_request, envelope);
report(c1.length === 0 && x1.length === 0, "oc-import.example.json：契約與交叉核對都通過", [...c1, ...x1].join("; "));
// 前端的場景美術檢查（scene_id、content_version、牆與 footprint）
const { assertWorldAssetsAvailable } = await import("../../apps/web/src/world-compatibility.ts");
try {
  assertWorldAssetsAvailable(envelope.run_request.world_config);
  report(true, "oc-import.example.json：apt4.0 場景美術可載入");
} catch (error) {
  report(false, "oc-import.example.json：apt4.0 場景美術可載入", String(error));
}

for (const name of readdirSync(dir).filter((f) => f.startsWith("negative-")).sort()) {
  // 每個反例只該有一個預期的錯，而且錯誤訊息要含 expect_error，免得因為別的原因被擋還顯示 PASS
  const { expect, kind, expect_error: wanted, run_request: run, room_assignment } = load(name);
  const c = contractErrors(run);
  const x = crossErrors(run, room_assignment ? { room_assignment } : undefined);
  const hits = (list) => list.length === 1 && list[0].includes(wanted);
  const ok = kind === "contract" ? hits(c) : c.length === 0 && hits(x);
  report(ok, `${name}：${expect}`, [...c, ...x].slice(0, 3).join("; "));
}
process.exit(failed ? 1 : 0);
