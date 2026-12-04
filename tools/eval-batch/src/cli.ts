import Anthropic from "@anthropic-ai/sdk";
import type { DecisionContext } from "@cog/contracts";
import {
  buildAnthropicRequest,
  estimateCost,
  parseMessageOutput,
  stableStringify,
  type AnthropicMessageLike,
  type BuiltAnthropicRequest,
  type TokenUsage,
} from "@cog/provider-anthropic";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface EvalBatchArguments {
  readonly inputDirectory: string;
  readonly models: readonly string[];
  readonly repeat: number;
  readonly submit: boolean;
  readonly outputDirectory: string;
}

export interface BatchRequest {
  readonly custom_id: string;
  readonly params: BuiltAnthropicRequest;
  readonly model: string;
  readonly source: string;
}

export interface EvalBatchRun {
  readonly requestCount: number;
  readonly estimatedUsd: number;
  readonly submitted: boolean;
}

interface BatchResult {
  readonly custom_id: string;
  readonly result:
    | { readonly type: "succeeded"; readonly message: AnthropicMessageLike }
    | { readonly type: string; readonly [key: string]: unknown };
}

interface BatchClient {
  readonly messages: {
    readonly batches: {
      create(params: { readonly requests: readonly unknown[] }): Promise<{ readonly id: string; readonly processing_status: string }>;
      retrieve(id: string): Promise<{ readonly id: string; readonly processing_status: string }>;
      results(id: string): Promise<AsyncIterable<BatchResult>>;
    };
  };
}

export interface EvalBatchDependencies {
  readonly client?: BatchClient;
  readonly log?: (line: string) => void;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

export function parseArguments(argv: readonly string[]): EvalBatchArguments {
  let inputDirectory: string | undefined;
  let models = ["claude-haiku-5-5", "claude-sonnet-5-5"];
  let repeat = 1;
  let submit = false;
  let outputDirectory = process.cwd();

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--models") {
      models = requiredValue(argv, ++index, "--models").split(",").filter(Boolean);
    } else if (argument === "--repeat") {
      repeat = Number.parseInt(requiredValue(argv, ++index, "--repeat"), 10);
    } else if (argument === "--submit") {
      submit = true;
    } else if (argument === "--dry-run") {
      submit = false;
    } else if (argument === "--output") {
      outputDirectory = requiredValue(argv, ++index, "--output");
    } else if (argument === "--input") {
      inputDirectory = requiredValue(argv, ++index, "--input");
    } else if (!argument?.startsWith("--") && inputDirectory === undefined) {
      inputDirectory = argument;
    } else {
      throw new Error(`Unknown argument: ${argument ?? ""}`);
    }
  }
  if (inputDirectory === undefined) throw new Error("A DecisionContext input directory is required");
  if (models.length === 0) throw new Error("--models must contain at least one model");
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error("--repeat must be a positive integer");
  return {
    inputDirectory: resolve(inputDirectory),
    models,
    repeat,
    submit,
    outputDirectory: resolve(outputDirectory),
  };
}

export async function buildBatchRequests(arguments_: EvalBatchArguments): Promise<BatchRequest[]> {
  const entries = (await readdir(arguments_.inputDirectory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === ".json")
    .sort((a, b) => a.name.localeCompare(b.name));
  const contexts: { readonly filename: string; readonly context: DecisionContext }[] = [];
  for (const entry of entries) {
    const text = await readFile(join(arguments_.inputDirectory, entry.name), "utf8");
    const value: unknown = JSON.parse(text);
    if (isDecisionContext(value)) contexts.push({ filename: entry.name, context: value });
  }

  const requests: BatchRequest[] = [];
  for (const { filename, context } of contexts) {
    for (const model of arguments_.models) {
      for (let repetition = 1; repetition <= arguments_.repeat; repetition += 1) {
        requests.push({
          custom_id: `${basename(filename, extname(filename))}-${model}-${repetition}`,
          params: buildAnthropicRequest(context, undefined, undefined, {
            routineModel: model,
            keyModel: model,
          }),
          model,
          source: filename,
        });
      }
    }
  }
  return requests;
}

export async function runEvalBatch(
  argv: readonly string[],
  dependencies: EvalBatchDependencies = {},
): Promise<EvalBatchRun> {
  const arguments_ = parseArguments(argv);
  const requests = await buildBatchRequests(arguments_);
  const estimatedUsd = requests.reduce((total, request) => total + estimateRequestCost(request), 0);
  const log = dependencies.log ?? console.log;

  if (!arguments_.submit) {
    log(`Dry run: ${requests.length} requests; estimated batch cost $${estimatedUsd.toFixed(6)}.`);
    return { requestCount: requests.length, estimatedUsd, submitted: false };
  }

  const client = dependencies.client ?? new Anthropic() as unknown as BatchClient;
  const batch = await client.messages.batches.create({
    requests: requests.map(({ custom_id, params }) => ({ custom_id, params })),
  });
  let status = batch;
  const sleep = dependencies.sleep ?? ((milliseconds: number) => new Promise<void>(
    (resolveSleep) => setTimeout(resolveSleep, milliseconds),
  ));
  while (status.processing_status !== "ended") {
    await sleep(5000);
    status = await client.messages.batches.retrieve(status.id);
  }

  const metadata = new Map(requests.map((request) => [request.custom_id, request]));
  const rows: ResultRow[] = [];
  const stream = await client.messages.batches.results(status.id);
  for await (const response of stream) {
    const request = metadata.get(response.custom_id);
    if (request === undefined) continue;
    rows.push(resultRow(response, request));
  }
  rows.sort((a, b) => a.custom_id.localeCompare(b.custom_id));
  await mkdir(arguments_.outputDirectory, { recursive: true });
  await writeFile(
    join(arguments_.outputDirectory, "results.jsonl"),
    rows.map((row) => stableStringify(row)).join("\n") + (rows.length === 0 ? "" : "\n"),
    "utf8",
  );
  await writeFile(join(arguments_.outputDirectory, "summary.md"), summaryMarkdown(rows), "utf8");
  log(`Batch ${status.id} ended; wrote ${rows.length} results.`);
  return { requestCount: requests.length, estimatedUsd, submitted: true };
}

interface ResultRow {
  readonly custom_id: string;
  readonly model: string;
  readonly source: string;
  readonly status: string;
  readonly format_valid: boolean;
  readonly usage: TokenUsage;
  readonly batch_usd: number;
  readonly output?: unknown;
}

function resultRow(response: BatchResult, request: BatchRequest): ResultRow {
  if (!isSucceededBatchResult(response.result)) {
    return {
      custom_id: response.custom_id,
      model: request.model,
      source: request.source,
      status: response.result.type,
      format_valid: false,
      usage: emptyUsage(),
      batch_usd: 0,
    };
  }
  const message = response.result.message;
  const output = parseMessageOutput(message);
  const usage = messageUsage(message);
  const base = {
    custom_id: response.custom_id,
    model: request.model,
    source: request.source,
    status: "succeeded",
    format_valid: output !== undefined && isModelOutput(output),
    usage,
    batch_usd: estimateCost(request.model, usage) * 0.5,
  };
  return output === undefined ? base : { ...base, output };
}

function isSucceededBatchResult(
  value: BatchResult["result"],
): value is { readonly type: "succeeded"; readonly message: AnthropicMessageLike } {
  return value.type === "succeeded"
    && "message" in value
    && typeof value.message === "object"
    && value.message !== null;
}

function summaryMarkdown(rows: readonly ResultRow[]): string {
  const models = [...new Set(rows.map((row) => row.model))].sort();
  const lines = [
    "# Evaluation summary",
    "",
    "| Model | Requests | Format pass rate | Input tokens | Cache write | Cache read | Output tokens | Batch cost |",
    "|---|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const model of models) {
    const selected = rows.filter((row) => row.model === model);
    const totals = selected.reduce((sum, row) => ({
      inputTokens: sum.inputTokens + row.usage.inputTokens,
      cacheCreationInputTokens: sum.cacheCreationInputTokens + row.usage.cacheCreationInputTokens,
      cacheReadInputTokens: sum.cacheReadInputTokens + row.usage.cacheReadInputTokens,
      outputTokens: sum.outputTokens + row.usage.outputTokens,
    }), emptyUsage());
    const passRate = selected.length === 0
      ? 0
      : selected.filter((row) => row.format_valid).length / selected.length;
    const cost = selected.reduce((sum, row) => sum + row.batch_usd, 0);
    lines.push(
      `| ${model} | ${selected.length} | ${(passRate * 100).toFixed(1)}% | ${totals.inputTokens} | ${totals.cacheCreationInputTokens} | ${totals.cacheReadInputTokens} | ${totals.outputTokens} | $${cost.toFixed(6)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function estimateRequestCost(request: BatchRequest): number {
  const inputTokens = Math.ceil(stableStringify(request.params).length / 4);
  return estimateCost(request.model, {
    inputTokens,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    outputTokens: request.params.max_tokens,
  }) * 0.5;
}

function messageUsage(message: AnthropicMessageLike): TokenUsage {
  return {
    inputTokens: numberOrZero(message.usage.input_tokens),
    cacheCreationInputTokens: numberOrZero(message.usage.cache_creation_input_tokens),
    cacheReadInputTokens: numberOrZero(message.usage.cache_read_input_tokens),
    outputTokens: numberOrZero(message.usage.output_tokens),
  };
}

function emptyUsage(): TokenUsage {
  return { inputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, outputTokens: 0 };
}

function numberOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isDecisionContext(value: unknown): value is DecisionContext {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (record["kind"] === "character_action" || record["kind"] === "memory_summary")
    && typeof record["actor_id"] === "string"
    && typeof record["prompt_template_version"] === "string"
    && typeof record["persona"] === "object"
    && Array.isArray(record["legal_actions"]);
}

function isModelOutput(value: Record<string, unknown>): boolean {
  const appraisal = value["appraisal"];
  const required = [
    "action_type", "target_id", "affordance_id", "item_id", "item_mode", "utterance",
    "tone", "share_fact_id", "wait_minutes", "intent", "appraisal", "desired_but_unavailable",
  ];
  const allowedActions = new Set(["move_to", "talk_to", "interact_with", "use_item", "wait"]);
  const allowedItemModes = new Set(["none", "consume", "give", "place"]);
  const allowedTones = new Set([
    "none", "neutral", "warm", "playful", "apologetic", "annoyed",
    "angry", "sad", "nervous", "teasing", "formal",
  ]);
  const allowedFeelings = new Set(["none", "warmer", "cooler", "more_trust", "less_trust"]);
  const appraisalRecord = typeof appraisal === "object" && appraisal !== null && !Array.isArray(appraisal)
    ? appraisal as Record<string, unknown>
    : undefined;
  return Object.keys(value).length === required.length
    && required.every((key) => Object.hasOwn(value, key))
    && typeof value["action_type"] === "string"
    && allowedActions.has(value["action_type"])
    && typeof value["target_id"] === "string"
    && typeof value["affordance_id"] === "string"
    && typeof value["item_id"] === "string"
    && typeof value["item_mode"] === "string"
    && allowedItemModes.has(value["item_mode"])
    && typeof value["utterance"] === "string"
    && value["utterance"].length <= 280
    && typeof value["tone"] === "string"
    && allowedTones.has(value["tone"])
    && typeof value["share_fact_id"] === "string"
    && Number.isInteger(value["wait_minutes"])
    && typeof value["wait_minutes"] === "number"
    && value["wait_minutes"] >= 0
    && value["wait_minutes"] <= 60
    && typeof value["intent"] === "string"
    && value["intent"].length <= 120
    && typeof value["desired_but_unavailable"] === "string"
    && value["desired_but_unavailable"].length <= 80
    && appraisalRecord !== undefined
    && Object.keys(appraisalRecord).length === 2
    && typeof appraisalRecord["target_id"] === "string"
    && typeof appraisalRecord["feeling"] === "string"
    && allowedFeelings.has(appraisalRecord["feeling"]);
}

function requiredValue(argv: readonly string[], index: number, option: string): string {
  const value = argv[index];
  if (value === undefined || value.startsWith("--")) throw new Error(`${option} requires a value`);
  return value;
}

async function main(): Promise<void> {
  await runEvalBatch(process.argv.slice(2));
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown evaluation failure";
    console.error(message);
    process.exitCode = 1;
  });
}
