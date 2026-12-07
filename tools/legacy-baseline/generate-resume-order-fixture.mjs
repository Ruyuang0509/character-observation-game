import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const fixture = resolve(
  root,
  "apps/server/test/fixtures/076e4d8-p1-1-portable-export.json",
);
if (existsSync(fixture)) {
  throw new Error("Refusing to overwrite archived fixture: " + fixture);
}

const result = spawnSync(
  process.execPath,
  [
    "node_modules/vitest/vitest.mjs",
    "run",
    "apps/server/test/resume-order-characterization.test.ts",
    "--pool=threads",
    "--maxWorkers=1",
    "-t",
    "writes the unmodified P1-1 portable HTTP response",
  ],
  {
    cwd: root,
    env: { ...process.env, COG_WRITE_RESUME_ORDER_FIXTURE: "1" },
    stdio: "inherit",
  },
);
if (result.status !== 0) process.exit(result.status ?? 1);

const sha256 = createHash("sha256").update(readFileSync(fixture)).digest("hex");
console.log("fixture sha256: " + sha256);
