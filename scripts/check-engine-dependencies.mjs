import { readdir, readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const engineRoot = join(repositoryRoot, "packages", "engine");
const sourceExtensions = new Set([".ts", ".tsx", ".mts", ".cts"]);
const nodeBuiltins = new Set(
  builtinModules.flatMap((specifier) => [specifier, specifier.replace(/^node:/u, "")]),
);
const forbiddenBrowserSpecifiers = new Set(["window", "document"]);

async function collectSourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectSourceFiles(path)));
    } else if (sourceExtensions.has(extname(entry.name))) {
      files.push(path);
    }
  }

  return files;
}

function importedSpecifiers(source) {
  const pattern = /\b(?:import|export)\s+(?:type\s+)?(?:[^"']*?\s+from\s+)?["']([^"']+)["']|\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/gu;
  return [...source.matchAll(pattern)].map((match) => match[1] ?? match[2]);
}

const files = await collectSourceFiles(engineRoot);
const violations = [];

for (const file of files) {
  const source = await readFile(file, "utf8");
  for (const specifier of importedSpecifiers(source)) {
    if (
      specifier.startsWith("node:") ||
      nodeBuiltins.has(specifier) ||
      forbiddenBrowserSpecifiers.has(specifier)
    ) {
      violations.push(relative(repositoryRoot, file) + " imports " + specifier);
    }
  }
}

if (violations.length > 0) {
  console.error("Engine dependency boundary failed:");
  for (const violation of violations) {
    console.error("- " + violation);
  }
  process.exitCode = 1;
} else {
  console.log(
    "Engine dependency boundary passed (" + files.length + " source file checked).",
  );
}
