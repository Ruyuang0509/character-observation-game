import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { createServer as createViteServer } from "vite";

import { createServer as createGameServer } from "@cog/server";

export default async function globalSetup(): Promise<() => Promise<void>> {
  const root = path.resolve(import.meta.dirname, "../../..");
  const databasePath = path.join(root, "tests", "acceptance", ".playwright.sqlite");
  const databaseFiles = [databasePath, databasePath + "-wal", databasePath + "-shm"];
  const artifactsPath = path.join(root, "tests", "acceptance", "test-results");
  const accessLogPath = path.join(artifactsPath, "playwright-access.log");
  const applicationLogPath = path.join(artifactsPath, "playwright-application.log");
  const generatedFiles = [...databaseFiles, accessLogPath, applicationLogPath];
  await Promise.all(generatedFiles.map(async (file) => { await rm(file, { force: true }); }));
  await mkdir(artifactsPath, { recursive: true });
  await Promise.all([accessLogPath, applicationLogPath].map(async (file) => {
    await writeFile(file, "", "utf8");
  }));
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
  await game.listen({ host: "127.0.0.1", port: 8791 });
  const web = await createViteServer({
    root: path.join(root, "apps", "web"),
    configFile: false,
    server: {
      host: "127.0.0.1",
      port: 5175,
      strictPort: true,
      proxy: {
        "/v1": {
          target: "http://127.0.0.1:8791",
          changeOrigin: true,
        },
      },
    },
  });
  await web.listen();
  return async () => {
    await web.close();
    await game.close();
    await Promise.all(generatedFiles.map(async (file) => { await rm(file, { force: true }); }));
  };
}
