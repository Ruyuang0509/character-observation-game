import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Ajv2020 } from "ajv/dist/2020.js";
import formatsModule from "ajv-formats";
import { describe, expect, it } from "vitest";

import {
  contractDefinitionNames,
  validateContract,
  validatorFor,
  type ContractDefinitionName,
} from "../src/index.js";

type JsonObject = Record<string, unknown>;

interface ManifestRow {
  path: string;
  definition: ContractDefinitionName;
  pending?: string;
  schema_expectation: { result: "valid" | "invalid" | "pending"; error_location: string | null };
  semantic_expectation: {
    result: string;
    category: string;
    code: string | null;
    pointer?: string;
  };
  first_semantic_error?: string;
  engine_only_rules?: Array<{ rule: string; semantic: string }>;
}

const examplesRoot = fileURLToPath(new URL("../../../docs/contracts/examples/", import.meta.url));
const fixtureRoot = fileURLToPath(new URL("./fixtures/", import.meta.url));

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"));
}

const manifest = readJson(examplesRoot + "/manifest.json") as {
  manifest_version: string;
  rows: ManifestRow[];
};
const currentSchema = readJson(
  fileURLToPath(new URL("../src/generated/cog-contracts.v1.schema.json", import.meta.url)),
);
const originalSchema = readJson(fixtureRoot + "/cog-contracts.v1.original.schema.json");
const vectors = readJson(fixtureRoot + "/number-hash-vectors.json");

function buildAjv(schema: JsonObject): Ajv2020 {
  const ajv = new Ajv2020({ allErrors: true, allowUnionTypes: true, strict: true });
  ajv.addKeyword({ keyword: "x-origin", schemaType: "string" });
  formatsModule.default(ajv);
  ajv.addSchema(schema);
  return ajv;
}

function listJsonFiles(directory: string, prefix = ""): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) {
      return listJsonFiles(directory + "/" + entry.name, relative + "/");
    }
    return entry.name.endsWith(".json") && entry.name !== "manifest.json" ? [relative] : [];
  });
}

function removeAtPointer(value: JsonObject, pointer: string): void {
  const parts = pointer.slice(1).split("/");
  let parent: JsonObject = value;
  for (const part of parts.slice(0, -1)) {
    parent = parent[part] as JsonObject;
  }
  delete parent[parts.at(-1)!];
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const rendered = JSON.stringify(value);
    if (rendered === undefined) throw new TypeError("not JSON data");
    return rendered;
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as JsonObject;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
    .join(",")}}`;
}

function usdToNanos(literal: string): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(literal);
  if (match === null) throw new Error(`invalid USD literal: ${literal}`);
  const whole = BigInt(match[1]!);
  const fraction = (match[2] ?? "").padEnd(10, "0");
  const nanos = BigInt(fraction.slice(0, 9) || "0");
  const roundUp = fraction[9] !== undefined && fraction[9] >= "5";
  return whole * 1_000_000_000n + nanos + (roundUp ? 1n : 0n);
}

function utf16Length(value: string): number {
  return value.length;
}

const forbiddenProperty = /^(api_?key|x-api-key|x-goog-api-key|authorization|bearer|credential[s]?|access_token|secret_key)$/i;

function credentialProperties(root: JsonObject): string[] {
  const found: string[] = [];
  function walk(node: unknown, path = ""): void {
    if (Array.isArray(node)) {
      node.forEach((child, index) => walk(child, `${path}/${index}`));
      return;
    }
    if (node === null || typeof node !== "object") return;
    const object = node as JsonObject;
    const properties = object.properties;
    if (properties !== null && typeof properties === "object" && !Array.isArray(properties)) {
      for (const [name, child] of Object.entries(properties as JsonObject)) {
        const propertyPath = `${path}/properties/${name}`;
        const authorization = (root.$defs as JsonObject).BudgetAuthorization as JsonObject;
        const legal =
          propertyPath === "/$defs/BudgetPermitResponse/properties/authorization" &&
          JSON.stringify(child) === JSON.stringify({ $ref: "#/$defs/BudgetAuthorization" }) &&
          authorization.additionalProperties === false;
        if (forbiddenProperty.test(name) && !legal) found.push(propertyPath);
        walk(child, propertyPath);
      }
    }
    for (const [name, child] of Object.entries(object)) {
      if (name !== "properties") walk(child, `${path}/${name}`);
    }
  }
  walk(root);
  return found;
}

describe("cog.v1 revision 1.1 bundle", () => {
  it("strictly compiles every named definition in the 1.2 reader bundle", () => {
    expect(contractDefinitionNames).toHaveLength(134);
    for (const definitionName of contractDefinitionNames) {
      expect(() => validatorFor(definitionName)).not.toThrow();
    }
  });

  it("resolves each ImportBody shape to exactly one of its three branches", () => {
    const bare = readJson(examplesRoot + "/07-save-snapshot.json");
    const versioned = readJson(examplesRoot + "/08-versioned-save.json") as JsonObject;
    const restoreWithEvidence = {
      snapshot: versioned,
      initial_starts: versioned.initial_starts,
      replay_trace: versioned.replay_trace,
    };
    const resumed = readJson(examplesRoot + "/20-resumed-legacy.json");
    const cases = [
      [bare, "SaveSnapshot"],
      [restoreWithEvidence, "RestoreWithEvidence"],
      [resumed, "ResumedLegacyEnvelope"],
    ] as const satisfies ReadonlyArray<
      readonly [unknown, "SaveSnapshot" | "RestoreWithEvidence" | "ResumedLegacyEnvelope"]
    >;
    const branches = [
      "SaveSnapshot",
      "RestoreWithEvidence",
      "ResumedLegacyEnvelope",
    ] as const;

    expect(currentSchema.$defs.ImportBody.oneOf).toHaveLength(3);
    for (const [value, expectedBranch] of cases) {
      expect(validateContract("ImportBody", value), expectedBranch).toBe(true);
      expect(branches.filter((branch) => validateContract(branch, value))).toEqual([
        expectedBranch,
      ]);
    }
  });

  it("keeps the original reader fixture and legacy example behavior", () => {
    const oldAjv = buildAjv(originalSchema);
    const currentAjv = buildAjv(currentSchema);
    const oldSave = oldAjv.getSchema(originalSchema.$id + "#/$defs/SaveSnapshot")!;
    const currentSave = currentAjv.getSchema(currentSchema.$id + "#/$defs/SaveSnapshot")!;
    const example07 = readJson(examplesRoot + "/07-save-snapshot.json");
    const legacyRoom = readJson(examplesRoot + "/negative/08-legacy-room-kind.json");
    expect(Object.keys(originalSchema.$defs)).toHaveLength(66);
    expect(oldSave(example07)).toBe(true);
    expect(currentSave(example07)).toBe(true);
    expect(oldSave(legacyRoom)).toBe(false);
    expect(currentSave(legacyRoom)).toBe(false);
  });

  it("gates every 1.1-only required field and rejects deleting only the marker", () => {
    const mother = readJson(examplesRoot + "/08-versioned-save.json") as JsonObject;
    for (const pointer of [
      "/initial_starts",
      "/resume_evidence",
      "/decision_records",
      "/replay_trace",
      "/versions/profile_versions",
      "/versions/scene_template_version",
      "/world_config/scene_template_version",
    ]) {
      const broken = structuredClone(mother);
      removeAtPointer(broken, pointer);
      expect(validateContract("SaveSnapshot", broken), pointer).toBe(false);
      expect(JSON.stringify(validatorFor("SaveSnapshot").errors), pointer).toContain(
        pointer.split("/").at(-1),
      );
    }
    const withoutMarker = structuredClone(mother);
    delete (withoutMarker.versions as JsonObject).contract_revision;
    expect(validateContract("SaveSnapshot", withoutMarker)).toBe(false);
  });

  it("keeps generic event compatibility while enforcing the 1.1 writer body", () => {
    const event = readJson(examplesRoot + "/15-joy-completed.json").events[0] as JsonObject;
    const legacyExtra = structuredClone(event);
    (legacyExtra.payload as JsonObject).legacy_note = "old reader field";
    expect(validateContract("CommittedEvent", legacyExtra)).toBe(true);
    expect(validateContract("WriterEvent11", legacyExtra)).toBe(false);
    const missingMarker = structuredClone(event);
    delete (missingMarker.payload as JsonObject).payload_version;
    expect(validateContract("CommittedEvent", missingMarker)).toBe(true);
    expect(validateContract("WriterEvent11", missingMarker)).toBe(false);
  });

  it("limits the authorization canary exemption to one closed reference", () => {
    expect(credentialProperties(currentSchema)).toEqual([]);
    const elsewhere = structuredClone(currentSchema);
    elsewhere.$defs.CreateSaveRequest.properties.authorization = { type: "string" };
    expect(credentialProperties(elsewhere)).toContain(
      "/$defs/CreateSaveRequest/properties/authorization",
    );
    const nested = structuredClone(currentSchema);
    nested.$defs.BudgetAuthorization.properties.api_key = { type: "string" };
    expect(credentialProperties(nested).some((path) => path.endsWith("/api_key"))).toBe(true);
    expect(
      validateContract("BudgetPermitResponse", readJson(examplesRoot + "/17-permit-response.json")),
    ).toBe(true);
  });

  it("places 413 in the shared error status and the 1 MiB rule only in SaveSnapshot", () => {
    expect(currentSchema.$defs.ErrorResponse.properties.error.properties.http_status.enum).toContain(413);
    const descriptions: string[] = [];
    function visit(value: unknown): void {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value !== null && typeof value === "object") {
        for (const [key, child] of Object.entries(value as JsonObject)) {
          if (key === "description" && typeof child === "string" && child.includes("1 MiB")) {
            descriptions.push(child);
          }
          visit(child);
        }
      }
    }
    visit(currentSchema);
    expect(descriptions).toHaveLength(1);
    expect(currentSchema.$defs.SaveSnapshot.description).toContain("whole file, including evidence");
  });
});

describe("contract example manifest", () => {
  it("has one row per materialized JSON file plus the pending legacy-writer row", () => {
    const materialized = listJsonFiles(examplesRoot).sort();
    const declared = manifest.rows.filter((row) => row.pending === undefined).map((row) => row.path).sort();
    expect(declared).toEqual(materialized);
    expect(manifest.rows.filter((row) => row.pending !== undefined)).toEqual([
      expect.objectContaining({ path: "10-legacy-plan.json", pending: "legacy-writer-delivery" }),
    ]);
  });

  it.each(manifest.rows.filter((row) => row.pending === undefined))(
    "$path behaves as declared against $definition",
    (row) => {
      const value = readJson(examplesRoot + "/" + row.path);
      const valid = validateContract(row.definition, value);
      expect(valid, JSON.stringify(validatorFor(row.definition).errors, null, 2)).toBe(
        row.schema_expectation.result === "valid",
      );
    },
  );

  it("covers empty page, empty label, missing label, and UTF-16 overflow", () => {
    expect(validateContract("EventsPage", readJson(examplesRoot + "/13-events-empty.json"))).toBe(true);
    expect(validateContract("CreateSaveRequest", { label: "" })).toBe(true);
    expect(validateContract("CreateSaveRequest", {})).toBe(false);
    const astralLabel = "😀".repeat(31);
    expect(validateContract("CreateSaveRequest", { label: astralLabel })).toBe(true);
    expect(utf16Length(astralLabel)).toBe(62);
    expect(utf16Length(astralLabel) <= 60).toBe(false);
  });

  it("declares the resumed-legacy engine boundary and exact negative findings", () => {
    const positive = manifest.rows.find((row) => row.path === "20-resumed-legacy.json")!;
    expect(positive.engine_only_rules).toEqual([
      { rule: "restore_without_restore_issues", semantic: "engine" },
      { rule: "rehash_after_restore", semantic: "engine" },
    ]);

    const expected: Record<string, { code: string; pointer: string; layer: "schema" | "semantic" }> = {
      "negative/20-marked-snapshot.json": {
        code: "RESUMED_SNAPSHOT_MARKED",
        pointer: "/snapshot/versions",
        layer: "schema",
      },
      "negative/20-prefix-chain.json": {
        code: "PREFIX_CHAIN_MISMATCH",
        pointer: "/resume_start/prefix_event_chain_head",
        layer: "semantic",
      },
      "negative/20-replay-initial-hash.json": {
        code: "REPLAY_INITIAL_HASH_MISMATCH",
        pointer: "/replay_segments/0/initial_state_hash",
        layer: "semantic",
      },
      "negative/20-writer-event.json": {
        code: "WRITER_EVENT_11_INVALID",
        pointer: "/snapshot/events/1",
        layer: "semantic",
      },
      "negative/20-missing-decision-record.json": {
        code: "DECISION_RECORD_MISSING",
        pointer: "/replay_segments/0/decision_records",
        layer: "semantic",
      },
      "negative/20-unverified-to.json": {
        code: "UNVERIFIED_VERSION_TO_MISMATCH",
        pointer: "/resume_start/unverified_state_versions/to",
        layer: "semantic",
      },
    };

    for (const [path, finding] of Object.entries(expected)) {
      const row = manifest.rows.find((candidate) => candidate.path === path)!;
      expect(row.semantic_expectation.code, path).toBe(finding.code);
      if (finding.layer === "schema") {
        expect(row.schema_expectation.error_location, path).toBe(finding.pointer);
      } else {
        expect(row.semantic_expectation.pointer, path).toBe(finding.pointer);
        expect(row.first_semantic_error, path).toBe(finding.code);
      }
    }

    const marked = readJson(examplesRoot + "/negative/20-marked-snapshot.json");
    expect(validateContract("ResumedLegacyEnvelope", marked)).toBe(false);
    expect(
      validatorFor("ResumedLegacyEnvelope").errors?.some((error) =>
        error.instancePath.startsWith("/snapshot/versions"),
      ),
    ).toBe(true);
  });
});

describe("shared exact-number and canonical-hash vectors", () => {
  it("rounds every shared USD literal to integer nanos", () => {
    for (const vector of vectors.usd_to_nanos as Array<{ literal: string; nanos: string }>) {
      expect(usdToNanos(vector.literal).toString(), vector.literal).toBe(vector.nanos);
    }
  });

  it("uses ECMAScript representation for every shared number", () => {
    for (const vector of vectors.canonical_numbers as Array<{
      literal: string;
      value: number;
      canonical: string;
    }>) {
      expect(canonical(vector.value), vector.literal).toBe(vector.canonical);
    }
  });

  it("orders UTF-16 keys and hashes every shared document", () => {
    for (const vector of vectors.canonical_documents as Array<{
      value: unknown;
      canonical: string;
      sha256: string;
    }>) {
      const rendered = canonical(vector.value);
      expect(rendered).toBe(vector.canonical);
      expect("sha256:" + createHash("sha256").update(rendered).digest("hex")).toBe(vector.sha256);
    }
  });

  it("computes every shared price case with integer nanos", () => {
    for (const vector of vectors.arithmetic as Array<{
      name: string;
      input_tokens: number;
      output_tokens: number;
      cache_read_input_tokens: number;
      cache_write_input_tokens: number;
      expected_nanos: string;
    }>) {
      const rates = vectors.price_table;
      const nanos =
        BigInt(vector.input_tokens) * BigInt(rates.input_nanos_per_token) +
        BigInt(vector.output_tokens) * BigInt(rates.output_nanos_per_token) +
        BigInt(vector.cache_read_input_tokens) * BigInt(rates.cache_read_nanos_per_token) +
        BigInt(vector.cache_write_input_tokens) * BigInt(rates.cache_write_nanos_per_token);
      expect(nanos.toString(), vector.name).toBe(vector.expected_nanos);
    }
  });

  it("keeps the safe integer and multiplication overflow controls live", () => {
    expect(BigInt(vectors.integer_boundaries.max_safe)).toBe(2n ** 53n - 1n);
    expect(BigInt(vectors.integer_boundaries.first_unsafe)).toBe(2n ** 53n);
    expect(
      BigInt(vectors.integer_boundaries.safe_factor) *
        BigInt(vectors.integer_boundaries.overflowing_rate),
    ).toBeGreaterThan(2n ** 53n - 1n);
  });
});

describe("unchanged baseline example bytes", () => {
  const hashes: Record<string, string> = {
    // SHA-256 of the committed (LF) blobs. .gitattributes marks the examples -text so every
    // checkout keeps these bytes; the first version of this table hashed a CRLF working copy.
    "01-decision-context.json": "d2c06bfdbdccb3c1d1e3033e6e3b6ea27bec5f3b0338bb9518d3917a6298a1d7",
    "02-model-output.json": "85473cebcb89622773febdde0660aba7c5a29cd8e628527fab49a2942d2e4ab6",
    "03-action-proposal.json": "923195afd088c673c5143e97cb72c10a6251398e4bea23b0f969f18c1fa248bd",
    "04-commit-result.json": "2b66b6e6b4e4ec9c316169d1c5265cd98eeed50937f032584fce4a88b685b09c",
    "05-rejected-proposal.json": "9a9a2bbe2f3970e212eb243e47795596b27ee99f1586dde6ab590155ec5caf21",
    "06-error-response.json": "3f1b8feaaac68eb05d88871382bfdc046debf4dfc584f5b273c764060750e4e6",
    "07-save-snapshot.json": "59f74f21b7bfcb6acc72650aa8b92c990d5d559730540683081de33f0c4a0fed",
  };
  it.each(Object.entries(hashes))("keeps %s byte-identical", (fileName, expected) => {
    expect(createHash("sha256").update(readFileSync(examplesRoot + "/" + fileName)).digest("hex")).toBe(
      expected,
    );
  });
});
