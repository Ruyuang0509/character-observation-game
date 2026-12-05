import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  MemoryFixtureStore,
  RecordingProvider,
  ReplayProvider,
  type FixtureStore,
  type RecordedFixture,
  type ReplayProviderOptions,
} from "./fixtures.ts";

export * from "./index.ts";
export {
  MemoryFixtureStore,
  RecordingProvider,
  ReplayProvider,
  type FixtureStore,
  type RecordedFixture,
  type ReplayProviderOptions,
};

export class NodeJsonFixtureStore implements FixtureStore {
  readonly #directory: string;

  constructor(directory: string) {
    this.#directory = directory;
  }

  async get(key: string): Promise<RecordedFixture | undefined> {
    assertKey(key);
    try {
      const text = await readFile(join(this.#directory, `${key}.json`), "utf8");
      const value: unknown = JSON.parse(text);
      return isRecordedFixture(value, key) ? value : undefined;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return undefined;
      throw error;
    }
  }

  async set(key: string, value: RecordedFixture): Promise<void> {
    assertKey(key);
    await mkdir(this.#directory, { recursive: true });
    await writeFile(
      join(this.#directory, `${key}.json`),
      `${JSON.stringify(value, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
  }
}

function assertKey(key: string): void {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new TypeError("Fixture key must be a SHA-256 hex digest");
}

function isRecordedFixture(value: unknown, key: string): value is RecordedFixture {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record["version"] === 1
    && record["key"] === key
    && typeof record["latencyMs"] === "number"
    && Array.isArray(record["usage"])
    && Object.hasOwn(record, "output");
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
