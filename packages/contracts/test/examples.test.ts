import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  validateContract,
  validatorFor,
  type ContractDefinitionName,
} from "../src/index.js";

const examples = [
  ["01-decision-context.json", "DecisionContext"],
  ["02-model-output.json", "ModelOutput"],
  ["03-action-proposal.json", "ActionProposal"],
  ["04-commit-result.json", "CommitResult"],
  ["05-rejected-proposal.json", "ActionProposal"],
  ["06-error-response.json", "ErrorResponse"],
  ["07-save-snapshot.json", "SaveSnapshot"],
] as const satisfies ReadonlyArray<readonly [string, ContractDefinitionName]>;

async function loadExample(fileName: string): Promise<unknown> {
  const path = new URL(
    "../../../docs/contracts/examples/" + fileName,
    import.meta.url,
  );
  return JSON.parse(await readFile(path, "utf8"));
}

describe("contract examples", () => {
  it.each(examples)("validates %s against %s", async (fileName, definitionName) => {
    const example = await loadExample(fileName);
    const valid = validateContract(definitionName, example);
    const errors = validatorFor(definitionName).errors;

    expect(valid, JSON.stringify(errors, null, 2)).toBe(true);
  });
});

describe("contract validators reject invalid input", () => {
  it.each(examples)("rejects an empty object for %s as %s", (_fileName, definitionName) => {
    expect(validateContract(definitionName, {})).toBe(false);
    expect(validateContract(definitionName, null)).toBe(false);
  });

  it("rejects an action proposal with an unknown action type", async () => {
    const broken = structuredClone(await loadExample("03-action-proposal.json")) as {
      action?: Record<string, unknown>;
    } & Record<string, unknown>;
    if (broken.action !== undefined && typeof broken.action === "object") {
      broken.action.action_type = "teleport";
    } else {
      broken.action_type = "teleport";
    }
    expect(validateContract("ActionProposal", broken)).toBe(false);
  });
});
