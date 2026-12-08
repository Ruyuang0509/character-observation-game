import { appendFileSync } from "node:fs";
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { format } from "node:util";

import { createServer as createViteServer } from "vite";

import { createServer as createGameServer } from "@cog/server";

const webPort = Number(process.env["COG_ACCEPT_WEB_PORT"] ?? 5175);
const gamePort = Number(process.env["COG_ACCEPT_GAME_PORT"] ?? 8791);

function installApplicationLogCapture(applicationLogPath: string): () => void {
  const append = (chunk: string | Uint8Array): void => {
    appendFileSync(applicationLogPath, chunk);
  };
  const wrapStream = (stream: NodeJS.WriteStream): (() => void) => {
    const originalWrite = stream.write;
    stream.write = function (
      this: NodeJS.WriteStream,
      chunk: string | Uint8Array,
      ...args: unknown[]
    ): boolean {
      append(chunk);
      return Reflect.apply(originalWrite, this, [chunk, ...args]) as boolean;
    } as typeof stream.write;
    return () => { stream.write = originalWrite; };
  };

  const restoreStdout = wrapStream(process.stdout);
  const restoreStderr = wrapStream(process.stderr);
  const consoleMethods = console as unknown as Record<string, unknown>;
  const originalConsoleMethods = new Map<string, (...args: unknown[]) => unknown>();
  for (const method of Object.getOwnPropertyNames(consoleMethods)) {
    const candidate = consoleMethods[method];
    if (typeof candidate !== "function" || method.startsWith("_") || method === "Console") {
      continue;
    }
    const original = candidate as (...args: unknown[]) => unknown;
    originalConsoleMethods.set(method, original);
    consoleMethods[method] = (...args: unknown[]) => {
      append(`[console.${method}] ${format(...args)}\n`);
      return Reflect.apply(original, console, args);
    };
  }

  return () => {
    for (const [method, original] of originalConsoleMethods) consoleMethods[method] = original;
    restoreStderr();
    restoreStdout();
  };
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const root = path.resolve(import.meta.dirname, "../../..");
  const databasePath = path.join(root, "tests", "acceptance", ".playwright.sqlite");
  const databaseFiles = [databasePath, databasePath + "-wal", databasePath + "-shm"];
  const artifactsPath = path.join(root, "tests", "acceptance", "test-results");
  const accessLogPath = path.join(artifactsPath, "playwright-access.log");
  const applicationLogPath = path.join(artifactsPath, "playwright-application.log");
  const generatedFiles = [...databaseFiles, accessLogPath, applicationLogPath];
  // Long runs set COG_ACCEPTANCE_KEEP_LOGS=1 so the access and application logs survive teardown
  // for diagnosis; they are still cleared at the start of the next run.
  const keepLogs = process.env["COG_ACCEPTANCE_KEEP_LOGS"] === "1";
  const teardownFiles = keepLogs ? databaseFiles : generatedFiles;
  await Promise.all(generatedFiles.map(async (file) => { await rm(file, { force: true }); }));
  await mkdir(artifactsPath, { recursive: true });
  await Promise.all([accessLogPath, applicationLogPath].map(async (file) => {
    await writeFile(file, "", "utf8");
  }));
  const restoreApplicationLogCapture = installApplicationLogCapture(applicationLogPath);
  try {
    const game = await createGameServer({
      databasePath,
    });
    game.addHook("onResponse", async (request, reply) => {
      await appendFile(accessLogPath, JSON.stringify({
        method: request.method,
        url: request.url,
        status: reply.statusCode,
      }) + "\n", "utf8");
    });
    game.addHook("onError", async (request, reply, error) => {
      await appendFile(applicationLogPath, JSON.stringify({
        method: request.method,
        url: request.url,
        status: reply.statusCode,
        error: error.message,
      }) + "\n", "utf8");
    });
    await game.listen({ host: "127.0.0.1", port: gamePort });
    const web = await createViteServer({
      root: path.join(root, "apps", "web"),
      configFile: false,
      server: {
        host: "127.0.0.1",
        port: webPort,
        strictPort: true,
        proxy: {
          "/v1": {
            target: `http://127.0.0.1:${gamePort}`,
            changeOrigin: true,
          },
        },
      },
    });
    await web.listen();
    return async () => {
      try {
        await web.close();
        await game.close();
      } finally {
        restoreApplicationLogCapture();
        await Promise.all(teardownFiles.map(async (file) => { await rm(file, { force: true }); }));
      }
    };
  } catch (error) {
    restoreApplicationLogCapture();
    throw error;
  }
}
