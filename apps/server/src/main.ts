import { createServer } from "./server.js";

const port = Number(process.env["PORT"] ?? "8787");
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error("PORT must be an integer from 0 to 65535.");
}

const server = await createServer();
await server.listen({ host: "127.0.0.1", port });

const stop = async (): Promise<void> => {
  await server.close();
};

process.once("SIGINT", () => { void stop(); });
process.once("SIGTERM", () => { void stop(); });
