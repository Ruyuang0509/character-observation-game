import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  ambientLineValidator,
  openingHookMysteryValidator,
  openingHookValidator,
  personaLevelValidator,
  personaPackValidator,
  personaParamsValidator,
  personaSetupValidator,
  reactionLibraryValidator,
  reactionLineValidator,
  validateContract,
  validatorFor,
  type ContractDefinitionName,
} from "../src/index.js";

type SchemaResult = "valid" | "invalid";

interface ManifestRow {
  path: string;
  definition: ContractDefinitionName;
  schema_expectation: { result: SchemaResult; error_location: string | null };
  semantic_expectation: { result: "pass" | "reject"; code: string | null };
  first_semantic_error?: string;
}

const examplesRoot = fileURLToPath(new URL("../../../docs/contracts/examples/", import.meta.url));
const manifest = JSON.parse(readFileSync(examplesRoot + "/manifest.json", "utf8")) as {
  rows: ManifestRow[];
};

const revision12Cases = [
  ["21-persona-setup.json", "SaveSnapshot", "valid"],
  ["negative/21-template-too-long.json", "ReactionLine", "valid"],
  ["negative/21-extra-placeholder.json", "ReactionLine", "valid"],
  ["negative/21-persona-level-three.json", "PersonaParams", "invalid"],
  ["negative/21-reaction-slot-two-lines.json", "ReactionLibrary", "invalid"],
  ["negative/21-duplicate-line-id.json", "PersonaPack", "valid"],
  ["negative/21-duplicate-character-pack.json", "PersonaSetup", "valid"],
  ["negative/21-unknown-pack-character.json", "SaveSnapshot", "valid"],
  ["negative/21-profile-version-mismatch.json", "SaveSnapshot", "valid"],
  ["negative/21-persona-hash-pair.json", "SaveSnapshot", "valid"],
  ["negative/21-content-hash-mismatch.json", "PersonaSetup", "valid"],
  ["negative/21-unknown-opening-hook.json", "SaveSnapshot", "valid"],
  ["negative/21-reserved-mystery.json", "PersonaSetup", "valid"],
  ["22-action-started-ambient.json", "CommittedEvent", "valid"],
  ["negative/22-ambient-unresolved-placeholder.json", "CommittedEvent", "valid"],
] as const satisfies ReadonlyArray<
  readonly [string, ContractDefinitionName, SchemaResult]
>;

function readExample(path: string): any {
  return JSON.parse(readFileSync(examplesRoot + "/" + path, "utf8"));
}

describe("cog.v1 revision 1.2 contracts", () => {
  it.each(revision12Cases)(
    "checks %s against %s with Ajv",
    (path, definition, expectedResult) => {
      const valid = validateContract(definition, readExample(path));
      expect(valid, JSON.stringify(validatorFor(definition).errors, null, 2)).toBe(
        expectedResult === "valid",
      );
    },
  );

  it("declares every 1.2 example and exact Python semantic expectation in the manifest", () => {
    const expectedSemanticCodes: Record<string, string | null> = {
      "21-persona-setup.json": null,
      "negative/21-template-too-long.json": "PERSONA_TEMPLATE_TOO_LONG",
      "negative/21-extra-placeholder.json": "PERSONA_TEMPLATE_INVALID",
      "negative/21-persona-level-three.json": "PERSONA_LEVEL_OUT_OF_RANGE",
      "negative/21-reaction-slot-two-lines.json": "REACTION_SLOT_SIZE",
      "negative/21-duplicate-line-id.json": "PERSONA_LINE_ID_DUPLICATE",
      "negative/21-duplicate-character-pack.json": "PERSONA_PACK_DUPLICATE",
      "negative/21-unknown-pack-character.json": "PERSONA_PACK_CHARACTER_UNKNOWN",
      "negative/21-profile-version-mismatch.json": "PERSONA_PROFILE_VERSION_MISMATCH",
      "negative/21-persona-hash-pair.json": "PERSONA_SETUP_HASH_PAIR_MISMATCH",
      "negative/21-content-hash-mismatch.json": "PERSONA_CONTENT_HASH_MISMATCH",
      "negative/21-unknown-opening-hook.json": "OPENING_HOOK_TEMPLATE_UNKNOWN",
      "negative/21-reserved-mystery.json": "OPENING_HOOK_MYSTERY_RESERVED",
      "22-action-started-ambient.json": null,
      "negative/22-ambient-unresolved-placeholder.json":
        "AMBIENT_LINE_UNRESOLVED_PLACEHOLDER",
    };

    const rows = new Map(
      manifest.rows
        .filter((row) => expectedSemanticCodes[row.path] !== undefined || row.path in expectedSemanticCodes)
        .map((row) => [row.path, row]),
    );
    expect([...rows.keys()].sort()).toEqual(Object.keys(expectedSemanticCodes).sort());
    for (const [path, expectedCode] of Object.entries(expectedSemanticCodes)) {
      const row = rows.get(path)!;
      expect(row.semantic_expectation.code, path).toBe(expectedCode);
      if (row.schema_expectation.result === "valid" && expectedCode !== null) {
        expect(row.first_semantic_error, path).toBe(expectedCode);
      }
    }
  });

  it("exports validators for all nine new definitions", () => {
    const setup = readExample("21-persona-setup.json").persona_setup;
    const pack = setup.packs[0];
    const ambient = readExample("22-action-started-ambient.json").payload.ambient_line;

    expect(personaLevelValidator(2)).toBe(true);
    expect(personaParamsValidator(pack.params)).toBe(true);
    expect(reactionLineValidator(pack.reactions.alone[0])).toBe(true);
    expect(reactionLibraryValidator(pack.reactions)).toBe(true);
    expect(personaPackValidator(pack)).toBe(true);
    expect(personaSetupValidator(setup)).toBe(true);
    expect(openingHookValidator(setup.opening_hook)).toBe(true);
    expect(
      openingHookMysteryValidator({
        seed_id: "seed_package_owner",
        answer_token: { kind: "owner", value: "chr_xiaoqing" },
        reveal_template_id: "env_package_reveal",
        dry_run: { reachable_by_tick: 30 },
      }),
    ).toBe(true);
    expect(ambientLineValidator(ambient)).toBe(true);
  });

  it("applies the complete 1.1 save gate to revision 1.2", () => {
    const save = readExample("21-persona-setup.json");
    for (const field of ["initial_starts", "resume_evidence", "decision_records", "replay_trace"] as const) {
      const broken = structuredClone(save);
      delete broken[field];
      expect(validateContract("SaveSnapshot", broken), field).toBe(false);
    }
  });
});
