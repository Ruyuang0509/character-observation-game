import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { transformWithOxc } from "vite";

const fixedUlidModule = "data:text/javascript," + encodeURIComponent(`
  let sequence = 0;
  export function ulid() {
    sequence += 1;
    return String(sequence).padStart(26, "0");
  }
`);

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "ulid") return { url: fixedUlidModule, shortCircuit: true };
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && specifier.endsWith(".js")) {
      return nextResolve(specifier.slice(0, -3) + ".ts", context);
    }
    throw error;
  }
}

export async function load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".ts")) {
    const source = await readFile(fileURLToPath(url), "utf8");
    const output = await transformWithOxc(source, fileURLToPath(url));
    return { format: "module", source: output.code, shortCircuit: true };
  }
  return nextLoad(url, context);
}
