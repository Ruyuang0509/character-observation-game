import path from "node:path";
import { pathToFileURL } from "node:url";

const checkoutRoot = process.env.COG_LEGACY_CHECKOUT_ROOT;

const WORKSPACE_ENTRYPOINTS = new Map([
  ["@cog/contracts", ["packages", "contracts", "src", "index.ts"]],
  ["@cog/engine", ["packages", "engine", "src", "index.ts"]],
]);

export async function resolve(specifier, context, nextResolve) {
  const workspacePath = WORKSPACE_ENTRYPOINTS.get(specifier);
  if (workspacePath !== undefined) {
    if (checkoutRoot === undefined || checkoutRoot === "") {
      throw new Error("COG_LEGACY_CHECKOUT_ROOT is required for workspace package resolution.");
    }
    return {
      shortCircuit: true,
      url: pathToFileURL(path.join(checkoutRoot, ...workspacePath)).href,
    };
  }

  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && specifier.endsWith(".js")) {
      return nextResolve(specifier.slice(0, -3) + ".ts", context);
    }
    throw error;
  }
}
