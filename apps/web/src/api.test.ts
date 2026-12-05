import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiClient } from "./api.js";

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
});
