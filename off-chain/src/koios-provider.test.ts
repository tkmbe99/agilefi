import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KoiosProvider } from "./koios-provider.js";

// Synthetic fixtures: test ordering and validation, not actual ledger parameters.
const models = { PlutusV3: [30, -31, 32], PlutusV1: [10, 11], PlutusV2: [20, 21] };
const row = { epoch_no: 42, cost_models: models };
const fetchMock = vi.fn<typeof fetch>();
function respond(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
}

describe("Koios provider cost models (DX-10)", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([
    ["mainnet", "https://api.koios.rest/api/v1"],
    ["preprod", "https://preprod.koios.rest/api/v1"],
    ["preview", "https://preview.koios.rest/api/v1"],
  ] as const)("selects the %s endpoint", async (network, base) => {
    respond([row]);
    await new KoiosProvider(network).fetchCostModels();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`${base}/epoch_params?order=epoch_no.desc&limit=1`, {
      headers: { Accept: "application/json" }, signal: expect.any(AbortSignal),
    });
  });

  it("authenticates the native cost model request when a token is supplied", async () => {
    respond([row]);
    await new KoiosProvider("preprod", "test-only-token").fetchCostModels();
    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), {
      headers: { Accept: "application/json", Authorization: "Bearer test-only-token" },
      signal: expect.any(AbortSignal),
    });
  });

  it("preserves language and parameter order, including negatives", async () => {
    respond([row]);
    expect(await new KoiosProvider("preprod").fetchCostModels()).toEqual([[10, 11], [20, 21], [30, -31, 32]]);
  });

  it.each([0, 42])("requests explicit epoch %s", async epoch => {
    respond([{ ...row, epoch_no: epoch }]);
    await new KoiosProvider("preprod").fetchCostModels(epoch);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get("_epoch_no")).toBe(String(epoch));
  });

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid epoch %s before HTTP", async epoch => {
    await expect(new KoiosProvider("preprod").fetchCostModels(epoch)).rejects.toThrow("Invalid epoch");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([[], [row, row], {}, null, [{ ...row, epoch_no: "42" }]].map(body => [body] as const))("rejects invalid epoch response %#", async body => {
    respond(body);
    await expect(new KoiosProvider("preprod").fetchCostModels()).rejects.toThrow("no matching epoch parameters");
  });

  it("rejects a different epoch than requested", async () => {
    respond([row]);
    await expect(new KoiosProvider("preprod").fetchCostModels(43)).rejects.toThrow("no matching epoch parameters");
  });

  it.each([undefined, [], [1.5], ["1"], [null], [Number.MAX_SAFE_INTEGER + 1]].map(model => [model] as const))("rejects invalid PlutusV3 model %#", async model => {
    respond([{ ...row, cost_models: { ...models, PlutusV3: model } }]);
    await expect(new KoiosProvider("preprod").fetchCostModels()).rejects.toThrow("no valid cost model for PlutusV3");
  });

  it.each(["PlutusV1", "PlutusV2"] as const)("rejects missing %s", async language => {
    respond([{ ...row, cost_models: { ...models, [language]: undefined } }]);
    await expect(new KoiosProvider("preprod").fetchCostModels()).rejects.toThrow(`no valid cost model for ${language}`);
  });

  it.each([429, 500])("reports HTTP %s with response body", async status => {
    fetchMock.mockResolvedValueOnce(new Response("service unavailable", { status }));
    await expect(new KoiosProvider("preprod").fetchCostModels()).rejects.toThrow(`HTTP ${status}): service unavailable`);
  });

  it("propagates network errors", async () => {
    const error = new TypeError("fetch failed");
    fetchMock.mockRejectedValueOnce(error);
    await expect(new KoiosProvider("preprod").fetchCostModels()).rejects.toBe(error);
  });

  it("propagates malformed JSON errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response("not JSON"));
    await expect(new KoiosProvider("preprod").fetchCostModels()).rejects.toBeInstanceOf(SyntaxError);
  });

  it("configures a 30-second timeout and propagates timeout errors", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const error = new DOMException("Request timed out", "TimeoutError");
    try {
      fetchMock.mockRejectedValueOnce(error);
      await expect(new KoiosProvider("preprod").fetchCostModels()).rejects.toBe(error);
      expect(timeout).toHaveBeenCalledWith(30_000);
    } finally {
      timeout.mockRestore();
    }
  });
});


describe("Koios chain tip compatibility for Settings", () => {
  beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
  afterEach(() => vi.unstubAllGlobals());
  const hash = "a".repeat(64);
  it("maps the authenticated tip to the Blockfrost-style latest block", async () => {
    respond([{ hash, block_time: 1785435419, abs_slot: 129752219, block_height: 42 }]);
    expect(await new KoiosProvider("preprod", "test-token").get("blocks/latest"))
      .toEqual({ hash, time: 1785435419, slot: 129752219, height: 42 });
    expect(fetchMock).toHaveBeenCalledWith("https://preprod.koios.rest/api/v1/tip", {
      headers: { Accept: "application/json", Authorization: "Bearer test-token" },
      signal: expect.any(AbortSignal),
    });
  });
  it("rejects an empty tip", async () => {
    respond([]);
    await expect(new KoiosProvider("preprod").get("blocks/latest")).rejects.toThrow("invalid chain tip");
  });
  it("rejects HTTP errors without including the response body", async () => {
    respond({}, 429);
    await expect(new KoiosProvider("preprod").get("blocks/latest")).rejects.toThrow("HTTP 429");
  });
});


it("does not send an empty Bearer header for anonymous Mesh Koios requests", () => {
  const headers = (provider: KoiosProvider) => (provider as unknown as {
    _axiosInstance: { defaults: { headers: { common: Record<string, string> } & Record<string, unknown> } };
  })._axiosInstance.defaults.headers;
  expect(headers(new KoiosProvider("preprod")).common.Authorization).toBeUndefined();
});
