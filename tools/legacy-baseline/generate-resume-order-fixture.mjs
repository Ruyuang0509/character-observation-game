import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const baseline = "076e4d8";
const protectedRoots = ["apps/server/src", "packages"];

function gitOutput(args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error !== undefined) {
    throw new Error("Cannot verify " + baseline + " source identity: " + result.error.message);
  }
  if (result.status !== 0) {
    throw new Error(
      "Cannot verify " + baseline + " source identity with git " + args[0] + ": " +
        result.stderr.trim(),
    );
  }
  return result.stdout;
}

function currentFiles(relativeDirectory) {
  const result = [];
  const visit = (relativePath) => {
    const directory = resolve(root, ...relativePath.split("/"));
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const child = relativePath + "/" + entry.name;
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile()) result.push(child);
      else throw new Error("Refusing non-file source entry: " + child);
    }
  };
  visit(relativeDirectory);
  return result;
}

function verifyBaselineSources() {
  const entries = gitOutput([
    "ls-tree",
    "-r",
    "-z",
    baseline,
    "--",
    ...protectedRoots,
  ]).split("\0").filter(Boolean);
  const expected = new Map(entries.map((entry) => {
    const tab = entry.indexOf("\t");
    if (tab < 0) throw new Error("Unexpected git ls-tree entry: " + entry);
    const [mode, type, object] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    if (mode === undefined || type !== "blob" || object === undefined) {
      throw new Error("Expected a baseline blob for " + path + ".");
    }
    return [path, object];
  }));
  const current = protectedRoots.flatMap(currentFiles).sort();
  const issues = [];
  for (const path of expected.keys()) {
    if (!current.includes(path)) issues.push("missing " + path);
  }
  for (const path of current) {
    const expectedHash = expected.get(path);
    if (expectedHash === undefined) {
      issues.push("extra " + path);
      continue;
    }
    const actualHash = gitOutput(["hash-object", "--", path]).trim();
    if (actualHash !== expectedHash) issues.push("changed " + path);
  }
  if (issues.length > 0) {
    throw new Error(
      "Refusing to label a fixture " + baseline +
        ": apps/server/src and packages are not byte-identical to that baseline:\n- " +
        issues.join("\n- "),
    );
  }
}

verifyBaselineSources();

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
