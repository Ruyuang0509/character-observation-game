import { rm } from "node:fs/promises";
import path from "node:path";

import { createServer as createViteServer } from "vite";

import { createServer as createGameServer } from "@cog/server";

export default async function globalSetup(): Promise<() => Promise<void>> {
  const root = path.resolve(import.meta.dirname, "../../..");
  const databasePath = path.join(root, "tests", "acceptance", ".playwright.sqlite");
  const databaseFiles = [databasePath, databasePath + "-wal", databasePath + "-shm"];
  await Promise.all(databaseFiles.map(async (file) => { await rm(file, { force: true }); }));
  const game = await createGameServer({
    databasePath,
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
    await Promise.all(databaseFiles.map(async (file) => { await rm(file, { force: true }); }));
  };
}
