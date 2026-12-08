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
  ["negative/21-template-line-separator.json", "ReactionLine", "valid"],
  ["negative/21-template-paragraph-separator.json", "ReactionLine", "valid"],
  ["negative/21-template-next-line.json", "ReactionLine", "valid"],
  ["negative/21-template-cjk-quote.json", "ReactionLine", "valid"],
  ["negative/21-persona-level-three.json", "PersonaParams", "invalid"],
  ["negative/21-reaction-slot-two-lines.json", "ReactionLibrary", "invalid"],
  ["negative/21-reaction-library-extra-placeholder.json", "ReactionLibrary", "valid"],
  ["negative/21-duplicate-line-id.json", "PersonaPack", "valid"],
  ["negative/21-duplicate-character-pack.json", "PersonaSetup", "valid"],
  ["negative/21-unknown-pack-character.json", "SaveSnapshot", "valid"],
  ["negative/21-profile-version-mismatch.json", "SaveSnapshot", "valid"],
  ["negative/21-persona-hash-pair.json", "SaveSnapshot", "valid"],
  ["negative/21-content-hash-mismatch.json", "PersonaSetup", "valid"],
  ["negative/21-unknown-opening-hook.json", "SaveSnapshot", "valid"],
  ["negative/21-reserved-mystery.json", "PersonaSetup", "valid"],
  ["negative/21-opening-hook-reserved-mystery.json", "OpeningHook", "valid"],
  ["22-action-started-ambient.json", "CommittedEvent", "valid"],
  ["negative/22-ambient-unresolved-placeholder.json", "CommittedEvent", "valid"],
  ["negative/22-payload-ambient-unresolved-placeholder.json", "PayloadActionStarted", "valid"],
] as const satisfies ReadonlyArray<
  readonly [string, ContractDefinitionName, SchemaResult]
>;

function readExample(path: string): any {
  return JSON.parse(readFileSync(examplesRoot + "/" + path, "utf8"));
}

describe("cog.v1 revision 1.2 contracts", () => {
  it("accepts only the two rulesets available to new-run opt-in", () => {
    const base = readExample("09-run-starts-omitted.json");
    for (const rulesetVersion of ["rs_m6.3", "rs_m7.1"] as const) {
      expect(validateContract("CreateRunRequest", {
        ...base,
        ruleset_version: rulesetVersion,
      }), rulesetVersion).toBe(true);
    }
    expect(validateContract("CreateRunRequest", {
      ...base,
      ruleset_version: "rs_future.1",
    })).toBe(false);
  });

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
      "negative/21-template-line-separator.json": "PERSONA_TEMPLATE_INVALID",
      "negative/21-template-paragraph-separator.json": "PERSONA_TEMPLATE_INVALID",
      "negative/21-template-next-line.json": "PERSONA_TEMPLATE_INVALID",
      "negative/21-template-cjk-quote.json": "PERSONA_TEMPLATE_INVALID",
      "negative/21-persona-level-three.json": "PERSONA_LEVEL_OUT_OF_RANGE",
      "negative/21-reaction-slot-two-lines.json": "REACTION_SLOT_SIZE",
      "negative/21-reaction-library-extra-placeholder.json": "PERSONA_TEMPLATE_INVALID",
      "negative/21-duplicate-line-id.json": "PERSONA_LINE_ID_DUPLICATE",
      "negative/21-duplicate-character-pack.json": "PERSONA_PACK_DUPLICATE",
      "negative/21-unknown-pack-character.json": "PERSONA_PACK_CHARACTER_UNKNOWN",
      "negative/21-profile-version-mismatch.json": "PERSONA_PROFILE_VERSION_MISMATCH",
      "negative/21-persona-hash-pair.json": "PERSONA_SETUP_HASH_PAIR_MISMATCH",
      "negative/21-content-hash-mismatch.json": "PERSONA_CONTENT_HASH_MISMATCH",
      "negative/21-unknown-opening-hook.json": "OPENING_HOOK_TEMPLATE_UNKNOWN",
      "negative/21-reserved-mystery.json": "OPENING_HOOK_MYSTERY_RESERVED",
      "negative/21-opening-hook-reserved-mystery.json": "OPENING_HOOK_MYSTERY_RESERVED",
      "22-action-started-ambient.json": null,
      "negative/22-ambient-unresolved-placeholder.json":
        "AMBIENT_LINE_UNRESOLVED_PLACEHOLDER",
      "negative/22-payload-ambient-unresolved-placeholder.json":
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

  it("rejects pack versions beyond the exactly representable integer range", () => {
    const pack = readExample("21-persona-setup.json").persona_setup.packs[0];
    expect(personaPackValidator({ ...pack, pack_version: 9007199254740991 })).toBe(true);
    expect(personaPackValidator({ ...pack, pack_version: 9007199254740992 })).toBe(false);
    expect(personaPackValidator({ ...pack, for_profile_version: 9007199254740992 })).toBe(false);
  });

  it("applies the complete 1.1 save gate to revision 1.2", () => {
    const save = readExample("21-persona-setup.json");
    for (const field of ["initial_starts", "resume_evidence", "decision_records", "replay_trace"] as const) {
      const broken = structuredClone(save);
      delete broken[field];
      expect(validateContract("SaveSnapshot", broken), field).toBe(false);
    }
  });

  it("requires revision 1.2 on saves that carry any 1.2 persona field", () => {
    const personaSave = readExample("21-persona-setup.json");
    const ambientEvent = readExample("22-action-started-ambient.json");
    const legacySave = readExample("07-save-snapshot.json");

    const markedCases: Array<readonly [string, any]> = [];
    const setup = structuredClone(personaSave);
    setup.versions.contract_revision = "1.1";
    markedCases.push(["persona_setup", setup]);

    const hash = structuredClone(personaSave);
    hash.versions.contract_revision = "1.1";
    delete hash.persona_setup;
    markedCases.push(["versions.persona_setup_hash", hash]);

    const ambient = structuredClone(personaSave);
    ambient.versions.contract_revision = "1.1";
    delete ambient.persona_setup;
    delete ambient.versions.persona_setup_hash;
    ambient.events = [ambientEvent];
    markedCases.push(["events[].payload.ambient_line", ambient]);

    for (const [label, save] of markedCases) {
      expect(validateContract("SaveSnapshot", save), label).toBe(false);
    }

    const unmarkedSetup = structuredClone(legacySave);
    unmarkedSetup.persona_setup = personaSave.persona_setup;
    expect(validateContract("SaveSnapshot", unmarkedSetup), "unmarked persona_setup").toBe(false);

    const unmarkedHash = structuredClone(legacySave);
    unmarkedHash.versions.persona_setup_hash = personaSave.versions.persona_setup_hash;
    expect(validateContract("SaveSnapshot", unmarkedHash), "unmarked persona_setup_hash").toBe(false);

    const unmarkedAmbient = structuredClone(legacySave);
    unmarkedAmbient.events = [ambientEvent];
    expect(validateContract("SaveSnapshot", unmarkedAmbient), "unmarked ambient_line").toBe(false);

    expect(validateContract("CommittedEvent", ambientEvent), "standalone event").toBe(true);
  });

  it("stores the engine state hash in the persona save and every derived save", () => {
    const expected = "sha256:98875b14ce7e8d47204c7aa085ebd8b5f87689553cb0b515f7026bd2fa28b5af";
    for (const path of [
      "21-persona-setup.json",
      "negative/21-persona-hash-pair.json",
      "negative/21-profile-version-mismatch.json",
      "negative/21-unknown-opening-hook.json",
      "negative/21-unknown-pack-character.json",
    ]) {
      const save = readExample(path);
      expect(save.state.state_hash, path).toBe(expected);
      expect(save.resume_evidence.state_hash, path).toBe(expected);
      expect(save.replay_trace.initial_state_hash, path).toBe(expected);
      expect(save.replay_trace.checks[0].state_hash, path).toBe(expected);
    }
  });

  it("stores the ambient text produced by substituting its frozen source template", () => {
    const save = readExample("21-persona-setup.json");
    const event = readExample("22-action-started-ambient.json");
    const ambient = event.payload.ambient_line;
    const actorName = save.profiles.find(
      (profile: any) => profile.character_id === event.actor_id,
    ).name;
    const source = save.persona_setup.packs
      .flatMap((pack: any) => Object.values(pack.reactions).flat())
      .find((line: any) => line.line_id === ambient.line_id);

    expect(source).toBeDefined();
    expect(ambient.text).toBe(source.text.replaceAll("{name}", actorName));
  });
});
