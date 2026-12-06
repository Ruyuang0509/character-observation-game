import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommittedEvent, DecisionContext, PendingDecision } from "@cog/contracts";
import {
  createBuiltInSample,
  issueDecision,
  nextEventChainHash,
  withStateHash,
  type CanonicalJsonValue,
} from "@cog/engine";

import { ApiClient } from "./api.js";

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
