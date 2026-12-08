import { createHash } from "node:crypto";
import { once } from "node:events";
import { access, open, readFile, readdir, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";

const SAFE_ENV_NAMES = [
  "ALLUSERSPROFILE",
  "APPDATA",
  "COMSPEC",
  "HOMEDRIVE",
  "HOMEPATH",
  "LOCALAPPDATA",
  "NUMBER_OF_PROCESSORS",
  "OS",
  "Path",
  "PATH",
  "PATHEXT",
  "PROCESSOR_ARCHITECTURE",
  "PROCESSOR_IDENTIFIER",
  "PROCESSOR_LEVEL",
  "PROCESSOR_REVISION",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "PUBLIC",
  "SystemDrive",
  "SystemRoot",
  "TEMP",
  "TMP",
  "USERDOMAIN",
  "USERNAME",
  "USERPROFILE",
  "windir",
];

export function safeChildEnvironment(extra = {}) {
  const environment = {};
  for (const name of SAFE_ENV_NAMES) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  return { ...environment, ...extra };
}

export async function findLegacyCheckout(writer, repositoryRoot = process.cwd()) {
  const direct = path.join(repositoryRoot, ".codex-run", "legacy", writer);
  const candidates = [direct];
  const worktreeParent = path.dirname(repositoryRoot);
  const siblings = await readdir(worktreeParent, { withFileTypes: true }).catch(() => []);
  for (const sibling of siblings) {
    if (!sibling.isDirectory()) continue;
    candidates.push(path.join(worktreeParent, sibling.name, ".codex-run", "legacy", writer));
  }
  for (const candidate of candidates) {
    try {
      await access(path.join(candidate, "apps", "server", "src", "main.ts"));
      return candidate;
    } catch {
      // Keep looking: legacy checkouts may live in a sibling evidence worktree.
    }
  }
  throw new Error(`Legacy checkout ${writer} was not found under ${worktreeParent}.`);
}

async function freePort() {
  const server = net.createServer();
  server.unref();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("Could not reserve a localhost port.");
  }
  const port = address.port;
  await new Promise((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
  return port;
}

export async function startServer(checkoutRoot, databasePath, logPath, requestedPort) {
  const port = requestedPort ?? await freePort();
  const spawnCwd = process.cwd();
  const loader = "./" + path.relative(
    spawnCwd,
    path.join(spawnCwd, "tools", "legacy-baseline", "typescript-loader.mjs"),
  ).replaceAll("\\", "/");
  const entry = "./" + path.relative(
    spawnCwd,
    path.join(checkoutRoot, "apps", "server", "src", "main.ts"),
  ).replaceAll("\\", "/");
  const logFile = await open(logPath, "a");
  let child;
  try {
    child = spawn(process.execPath, [
      "--no-warnings",
      "--experimental-strip-types",
      "--experimental-loader",
      loader,
      entry,
    ], {
      cwd: spawnCwd,
      env: safeChildEnvironment({
        PORT: String(port),
        COG_DATABASE_PATH: databasePath,
        COG_DEBUG_ERRORS: "0",
        COG_LEGACY_CHECKOUT_ROOT: checkoutRoot,
        NODE_NO_WARNINGS: "1",
      }),
      windowsHide: true,
      stdio: ["ignore", logFile.fd, logFile.fd],
    });
  } catch (error) {
    await logFile.close();
    throw error;
  }

  let exited = false;
  child.once("exit", () => { exited = true; });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  let lastError;
  while (Date.now() < deadline && !exited) {
    try {
      await fetch(`${baseUrl}/__legacy_baseline_ready`);
      return {
        baseUrl,
        async stop() {
          if (!exited) {
            child.kill("SIGTERM");
            await Promise.race([
              once(child, "exit"),
              new Promise((resolve) => setTimeout(resolve, 5_000)),
            ]);
            if (!exited) child.kill("SIGKILL");
          }
          await logFile.close();
        },
      };
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (!exited) child.kill("SIGKILL");
  await logFile.close();
  const logs = await readFile(logPath, "utf8").catch(() => "");
  throw new Error(`Server failed to start from ${checkoutRoot}: ${String(lastError ?? logs)}`);
}

function parseResponseBody(text, contentType) {
  if (text === "") return null;
  if (contentType.includes("application/json")) return JSON.parse(text);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export class HttpRecorder {
  constructor(baseUrl, record = true) {
    this.baseUrl = baseUrl;
    this.record = record;
    this.cookie = null;
    this.lockEpoch = null;
    this.exchanges = [];
    this.nextIndex = 0;
  }

  async request(method, requestPath, requestBody = null, options = {}) {
    const headers = {};
    if (requestBody !== null) headers["content-type"] = "application/json";
    if (this.cookie !== null) headers.cookie = this.cookie;
    if (options.lock === true && this.lockEpoch !== null) {
      headers["x-run-lock-epoch"] = String(this.lockEpoch);
    }
    const response = await fetch(this.baseUrl + requestPath, {
      method,
      headers,
      ...(requestBody === null ? {} : { body: JSON.stringify(requestBody) }),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie !== null) this.cookie = setCookie.split(";", 1)[0] ?? null;
    const text = await response.text();
    const body = parseResponseBody(text, response.headers.get("content-type") ?? "");
    const exchange = {
      index: this.nextIndex,
      method,
      path: requestPath,
      request_body: requestBody,
      status: response.status,
      response_body: body,
    };
    this.nextIndex += 1;
    if (this.record) this.exchanges.push(exchange);
    if (options.expected !== undefined) {
      const expected = Array.isArray(options.expected) ? options.expected : [options.expected];
      if (!expected.includes(response.status)) {
        throw new Error(`${method} ${requestPath} returned ${response.status}: ${JSON.stringify(body)}`);
      }
    }
    return exchange;
  }

  async claim(runId) {
    const exchange = await this.request("POST", `/v1/runs/${runId}/claim`, {}, { expected: 200 });
    this.lockEpoch = exchange.response_body.run_lock_epoch;
    return exchange;
  }
}

export function jsonText(value, pretty = false) {
  return JSON.stringify(value, null, pretty ? 2 : undefined) + "\n";
}

export async function writeJson(filePath, value, pretty = false) {
  const text = jsonText(value, pretty);
  await writeFile(filePath, text, "utf8");
  return Buffer.byteLength(text);
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function positionKey(position) {
  return `${position.x},${position.y}`;
}
