import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sha256 } from "./lib.mjs";

const toolDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(toolDir, "..", "..");
const fixtureDir = path.join(root, "tests", "fixtures", "legacy");
const directoryNames = await readdir(fixtureDir);
const manifestNames = directoryNames
  .filter((name) => /^manifest(?:-[a-z0-9_.-]+)?\.json$/u.test(name))
  .sort();
if (manifestNames.length === 0) throw new Error("Legacy fixture manifest is absent.");

const listed = new Set();
let totalBytes = 0;
const oversize = [];
let fileCount = 0;
for (const manifestName of manifestNames) {
  const manifest = JSON.parse(await readFile(path.join(fixtureDir, manifestName), "utf8"));
  if (manifest.schema_version !== "legacy-baseline-manifest.v1" ||
      !Array.isArray(manifest.writers) || !Array.isArray(manifest.files)) {
    throw new Error(`Unsupported or malformed legacy fixture manifest: ${manifestName}.`);
  }
  const writerKeys = new Set(manifest.writers.map((writer) =>
    `${writer.commit}\u0000${writer.ruleset}`));
  for (const entry of manifest.files) {
    if (typeof entry.path !== "string" || path.basename(entry.path) !== entry.path) {
      throw new Error(`Manifest path must be a fixture-directory basename: ${String(entry.path)}`);
    }
    if (listed.has(entry.path)) throw new Error(`Duplicate manifest row: ${entry.path}`);
    if (!writerKeys.has(`${entry.writer_commit}\u0000${entry.ruleset}`)) {
      throw new Error(`${entry.path}: writer/ruleset is not declared by ${manifestName}.`);
    }
    listed.add(entry.path);
    fileCount += 1;
    const filePath = path.join(fixtureDir, entry.path);
    const bytes = await readFile(filePath);
    const info = await stat(filePath);
    const actualHash = sha256(bytes);
    if (info.size !== entry.bytes) {
      throw new Error(`${entry.path}: expected ${entry.bytes} bytes, found ${info.size}.`);
    }
    if (actualHash !== entry.sha256) {
      throw new Error(`${entry.path}: expected sha256 ${entry.sha256}, found ${actualHash}.`);
    }
    totalBytes += info.size;
    if (info.size > 1024 * 1024) oversize.push(`${entry.path} (${info.size} bytes)`);

    const parsed = JSON.parse(bytes.toString("utf8"));
    if (entry.role.startsWith("snapshot-") && parsed.versions?.ruleset_version !== entry.ruleset) {
      throw new Error(`${entry.path}: snapshot ruleset does not match manifest.`);
    }
    if (["tape", "digests", "divergence"].includes(entry.role) &&
        parsed.writer_commit !== entry.writer_commit) {
      throw new Error(`${entry.path}: writer commit does not match manifest.`);
    }
  }
}

const directoryJson = directoryNames
  .filter((name) => name.endsWith(".json") && !manifestNames.includes(name));
for (const name of directoryJson) {
  if (!listed.has(name)) throw new Error(`Unlisted JSON fixture: ${name}`);
}
for (const name of listed) {
  if (!directoryJson.includes(name)) throw new Error(`Manifest file is absent from fixture directory: ${name}`);
}

console.log(`verified ${manifestNames.length} manifests, ${fileCount} files, ${totalBytes} bytes`);
if (oversize.length > 0) {
  console.log(`files over the preferred 1 MiB target: ${oversize.join(", ")}`);
}
