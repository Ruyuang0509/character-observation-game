import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "json-schema-to-typescript";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const schemaSource = resolve(
  packageRoot,
  "..",
  "..",
  "docs",
  "contracts",
  "cog-contracts.v1.schema.json",
);
const generatedDirectory = resolve(packageRoot, "src", "generated");
const generatedSchema = resolve(generatedDirectory, "cog-contracts.v1.schema.json");
const generatedTypes = resolve(generatedDirectory, "contract-types.ts");

const schema = JSON.parse(await readFile(schemaSource, "utf8"));
const types = await compile(schema, "CogContracts", {
  bannerComment:
    "/* This file is generated from docs/contracts/cog-contracts.v1.schema.json. Do not edit directly. */",
  style: {
    bracketSpacing: true,
    printWidth: 100,
    semi: true,
    singleQuote: false,
    tabWidth: 2,
    trailingComma: "all",
    useTabs: false,
  },
  unreachableDefinitions: true,
});

await mkdir(generatedDirectory, { recursive: true });
await copyFile(schemaSource, generatedSchema);
await writeFile(generatedTypes, types, "utf8");

console.log(
  "Generated contract types and runtime schema from docs/contracts/cog-contracts.v1.schema.json.",
);
