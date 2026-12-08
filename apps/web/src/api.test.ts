import { afterEach, describe, expect, it, vi } from "vitest";

import { validatorFor } from "@cog/contracts";
import type {
  CharacterProfile,
  CommittedEvent,
  CreateRunRequest,
  CreateRunResponse,
  DecisionContext,
  ErrorResponse,
  PendingDecision,
  SaveSnapshot,
} from "@cog/contracts";
import {
  createBuiltInSample,
  issueDecision,
  nextEventChainHash,
  withStateHash,
  type CanonicalJsonValue,
} from "@cog/engine";

import { ApiClient } from "./api.js";

function errorResponse(
  code: ErrorResponse["error"]["code"],
  httpStatus: ErrorResponse["error"]["http_status"],
  details: Partial<ErrorResponse["error"]> = {},
): ErrorResponse {
  return {
    schema_version: "cog.v1",
    request_id: "req_web_api_test",
    error: {
      code,
      http_status: httpStatus,
      message: "請求失敗。",
      retryable: false,
      retry_hint: { kind: "stop", attempts_left: 0 },
      violations: [],
      ...details,
    },
  };
}

function snapshotFixture(): SaveSnapshot {
  const sample = createBuiltInSample();
  return {
    schema_version: "cog.v1",
    save_id: "sav_web_api_test",
    run_id: sample.world.run_id,
    created_at: "2030-01-01T00:00:00.000Z",
    label: "API 測試存檔",
    versions: {
      engine_version: "0.1.0",
      ruleset_version: "rs_core.1",
      content_version: sample.worldConfig.content_version,
      prompt_template_version: "pt_char_action.1",
      log_template_version: "lt_zh_tw.1",
    },
    seed: "5f2c9a7e13b40d68",
    world_config: sample.worldConfig,
    profiles: sample.profiles as SaveSnapshot["profiles"],
    state: sample.world,
    memories: [],
    events: sample.events,
    event_chain_head: sample.eventChainHead,
  };
}

function decisionContextFor(trigger: PendingDecision): DecisionContext {
  const base = createBuiltInSample();
  const stateVersion = base.world.state_version + 1;
  const seq = base.world.last_event_seq + 1;
  const event: CommittedEvent = {
    event_id: trigger.source_event_id ?? `evt_${String(seq).padStart(6, "0")}`,
    run_id: base.world.run_id,
    seq,
    state_version: stateVersion,
    tick: base.world.sim_tick,
    type: "environment_event",
    actor_id: null,
    payload: { kind: "test_dramatic_trigger" },
    source: "rule",
    decision_id: null,
    proposal_id: null,
    cause_event_ids: [],
    perceived_by: [trigger.actor_id],
    log_text: "測試用的戲劇事件發生了。",
  };
  const state = withStateHash({
    ...base,
    world: {
      ...base.world,
      state_version: stateVersion,
      last_event_seq: seq,
    },
    events: [...base.events, event],
    pendingDecisions: [...base.pendingDecisions, trigger],
    eventChainHead: nextEventChainHash(
      base.eventChainHead,
      event as unknown as CanonicalJsonValue,
    ),
  });
  return issueDecision(state, {
    actorId: trigger.actor_id,
    decisionId: "dec_no_content_01",
    turnId: 1,
    leaseExpiresAt: "2030-01-01T00:00:00.000Z",
    trigger,
  }).context;
}

describe("ApiClient usage reporting", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("只把白名單用量數字送到遊戲後端", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient();
    client.runId = "run_usage_test";
    client.lockEpoch = 7;

    await client.reportUsage({
      calls: 3,
      input_tokens: 120,
      output_tokens: 30,
      cache_read_input_tokens: 80,
      cache_write_input_tokens: 10,
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/v1/runs/run_usage_test/usage");
    expect(init.headers).toEqual({
      "content-type": "application/json",
      "X-Run-Lock-Epoch": "7",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      schema_version: "cog.v1",
      calls: 3,
      input_tokens: 120,
      output_tokens: 30,
      cache_read_input_tokens: 80,
      cache_write_input_tokens: 10,
    });
  });

  it("接管後才讀取摘要，因此會包含舊分頁在 claim 前送達的最後用量", async () => {
    let calls = 1;
    const requestOrder: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requestOrder.push(url);
      if (url.endsWith("/claim")) {
        // Simulate the old owner reporting once more immediately before the lock changes hands.
        calls = 2;
        return Response.json({ run_lock_epoch: 8 });
      }
      return Response.json({
        schema_version: "cog.v1",
        run_id: "run_takeover",
        state_version: 3,
        sim_tick: 1080,
        state_hash: `sha256:${"0".repeat(64)}`,
        event_count: 0,
        state: {},
        usage: {
          schema_version: "cog.v1",
          calls,
          input_tokens: 120,
          output_tokens: 30,
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await new ApiClient().attach("run_takeover");

    expect(requestOrder).toEqual([
      "/v1/runs/run_takeover/claim",
      "/v1/runs/run_takeover",
    ]);
    expect(summary.usage.calls).toBe(2);
  });

  it("直接向權威端開啟已發布的決策，不先額外讀取 state", async () => {
    const fetchMock = vi.fn(async () => Response.json({
      decision_id: "dec_authority001",
    }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient();
    client.runId = "run_availability";
    client.lockEpoch = 4;

    await expect(client.openDecision({
      actor_id: "chr_xiaoqing",
      reason: "addressed",
      source_event_id: "evt_000001",
      not_before_tick: 1080,
    })).resolves.toMatchObject({ decision_id: "dec_authority001" });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/v1/runs/run_availability/decisions");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "content-type": "application/json",
      "X-Run-Lock-Epoch": "4",
    });
  });

  it("協商付費派工時送出能力標頭並保存回應的 cause 與語義上限", async () => {
    const pending: PendingDecision = {
      actor_id: "chr_xiaoqing",
      reason: "perceived_event",
      source_event_id: "evt_000001",
      not_before_tick: 1080,
    };
    const context: DecisionContext = {
      ...decisionContextFor(pending),
      decision_id: "dec_paidcapability001",
      semantic_attempt_limit: 3,
    };
    expect(validatorFor<DecisionContext>("DecisionContext")(context)).toBe(true);
    const causeId = `sha256:${"8".repeat(64)}` as const;
    const fetchMock = vi.fn(async () => Response.json(context, {
      status: 201,
      headers: {
        "X-COG-Paid-Dispatch": "1",
        "X-COG-Cause-Id": causeId,
      },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient();
    client.runId = context.run_id;
    client.lockEpoch = 7;
    client.enablePaidDispatch();

    const opened = await client.openDecision(pending);

    expect(opened).toEqual(context);
    expect(client.paidDispatchAuthority(context)).toEqual({
      causeId,
      semanticAttemptLimit: 3,
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toEqual({
      "content-type": "application/json",
      "X-Run-Lock-Epoch": "7",
      "X-COG-Paid-Dispatch": "1",
    });
  });

  it("把開啟決策與放棄決策的 204 回應明確轉成 null", async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request) =>
      new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient();
    client.runId = "run_no_content";
    client.lockEpoch = 5;
    const pending: PendingDecision = {
      actor_id: "chr_xiaoqing",
      reason: "addressed",
      source_event_id: "evt_000001",
      not_before_tick: 1080,
    };
    const context = decisionContextFor(pending);

    await expect(client.openDecision(pending)).resolves.toBeNull();
    await expect(client.abandon(context, "aborted", 0)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      "/v1/runs/run_no_content/decisions",
      `/v1/runs/${context.run_id}/decisions/${context.decision_id}/abandon`,
    ]);
  });
});

describe("ApiClient run and restore contracts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends optional starts and scheduler_mode and returns CreateRunResponse", async () => {
    const sample = createBuiltInSample();
    const created: CreateRunResponse = {
      schema_version: "cog.v1",
      run_id: sample.world.run_id,
      state_version: sample.world.state_version,
      sim_tick: sample.world.sim_tick,
      state: sample.world,
      events: sample.events,
      event_chain_head: sample.eventChainHead,
    };
    const starts: NonNullable<CreateRunRequest["starts"]> = [{
      character_id: sample.profiles[0]!.character_id,
      location_id: sample.worldConfig.scene.locations[0]!.location_id,
    }];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "/v1/runs") return Response.json(created, { status: 201 });
      return Response.json({
        schema_version: "cog.v1",
        run_id: created.run_id,
        run_lock_epoch: 3,
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = new ApiClient();
    await expect(client.createRun(
      sample.worldConfig,
      structuredClone(sample.profiles) as CharacterProfile[],
      { starts, scheduler_mode: "mock" },
    )).resolves.toEqual(created);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/v1/runs");
    expect(JSON.parse(init.body as string)).toEqual({
      world_config: sample.worldConfig,
      profiles: sample.profiles,
      starts,
      scheduler_mode: "mock",
    });
  });

  it("also accepts starts and scheduler mode as positional optional fields", async () => {
    const sample = createBuiltInSample();
    const starts: NonNullable<CreateRunRequest["starts"]> = [{
      character_id: sample.profiles[0]!.character_id,
      location_id: sample.worldConfig.scene.locations[0]!.location_id,
    }];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      if (String(input).endsWith("/claim")) {
        return Response.json({
          schema_version: "cog.v1",
          run_id: sample.world.run_id,
          run_lock_epoch: 2,
        });
      }
      return Response.json({
        schema_version: "cog.v1",
        run_id: sample.world.run_id,
        state_version: sample.world.state_version,
        sim_tick: sample.world.sim_tick,
        state: sample.world,
        events: sample.events,
        event_chain_head: sample.eventChainHead,
      }, { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await new ApiClient().createRun(
      sample.worldConfig,
      structuredClone(sample.profiles) as CharacterProfile[],
      starts,
      "mock",
    );

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ starts, scheduler_mode: "mock" });
  });

  it("includes a 422 request_issue pointer in the readable error", async () => {
    const sample = createBuiltInSample();
    const response = errorResponse("SCHEMA_INVALID", 422, {
      request_issue: {
        code: "FIELD_COMBINATION",
        request_pointer: "/starts/0/location_id",
      },
    });
    const fetchMock = vi.fn(async (_input: string | URL | Request) =>
      Response.json(response, { status: 422 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(new ApiClient().createRun(
      sample.worldConfig,
      structuredClone(sample.profiles) as CharacterProfile[],
    )).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining("/starts/0/location_id"),
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("keeps the active run when an import returns restore diagnostics", async () => {
    const response = errorResponse("SCHEMA_INVALID", 422, {
      restore_issues: [{
        code: "VERSION_EVIDENCE_MISSING",
        actor_id: "chr_xiaoqing",
        detail: "missing version evidence",
      }],
    });
    const fetchMock = vi.fn(async (_input: string | URL | Request) =>
      Response.json(response, { status: 422 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new ApiClient();
    client.runId = "run_current";
    client.lockEpoch = 9;

    await expect(client.importSave(snapshotFixture())).rejects.toMatchObject({
      status: 422,
      response,
    });
    expect(client.runId).toBe("run_current");
    expect(client.lockEpoch).toBe(9);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/v1/saves/import");
  });
});
