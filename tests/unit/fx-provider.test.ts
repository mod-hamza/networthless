import { describe, expect, it, vi } from "vitest";
import { FxProviderError, OpenErApiProvider } from "@/server/providers/fx";

const UNIX_2026_11_02 = Date.UTC(2026, 10, 2, 6, 0, 0) / 1000;

const payload = {
  result: "success",
  provider: "https://www.exchangerate-api.com",
  base_code: "USD",
  time_last_update_unix: UNIX_2026_11_02,
  rates: { USD: 1, AED: 3.6725, EUR: 0.9 },
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("OpenErApiProvider", () => {
  it("fetches the base endpoint and maps date and rates to decimal strings", async () => {
    const fetchFn = vi.fn(async (_url: string) => jsonResponse(payload));
    const p = new OpenErApiProvider(fetchFn);

    const out = await p.fetchLatest("USD");

    expect(fetchFn).toHaveBeenCalledWith("https://open.er-api.com/v6/latest/USD");
    expect(out.date).toBe("2026-11-02");
    expect(out.rates.AED).toBe("3.672500000000");
    expect(out.rates.EUR).toBe("0.900000000000");
    expect(out.rates.USD).toBe("1.000000000000");
    expect(p.name).toBe("open.er-api");
  });

  it("uppercases the base code in the URL", async () => {
    const fetchFn = vi.fn(async (_url: string) => jsonResponse(payload));
    await new OpenErApiProvider(fetchFn).fetchLatest("aed");
    expect(fetchFn).toHaveBeenCalledWith("https://open.er-api.com/v6/latest/AED");
  });

  it("throws FxProviderError on a non-2xx response", async () => {
    const fetchFn = vi.fn(async (_url: string) => jsonResponse({}, 500));
    await expect(new OpenErApiProvider(fetchFn).fetchLatest("USD")).rejects.toBeInstanceOf(FxProviderError);
  });

  it("throws FxProviderError when result is not success", async () => {
    const fetchFn = vi.fn(async (_url: string) => jsonResponse({ ...payload, result: "error" }));
    await expect(new OpenErApiProvider(fetchFn).fetchLatest("USD")).rejects.toBeInstanceOf(FxProviderError);
  });

  it("throws FxProviderError on a malformed payload", async () => {
    const fetchFn = vi.fn(async (_url: string) => jsonResponse({ result: "success", time_last_update_unix: 1 }));
    await expect(new OpenErApiProvider(fetchFn).fetchLatest("USD")).rejects.toBeInstanceOf(FxProviderError);
  });

  it("throws FxProviderError when the network call fails", async () => {
    const fetchFn = vi.fn(async (_url: string): Promise<Response> => {
      throw new Error("ECONNRESET");
    });
    await expect(new OpenErApiProvider(fetchFn).fetchLatest("USD")).rejects.toBeInstanceOf(FxProviderError);
  });

  it("rejects an invalid base code without calling fetch", async () => {
    const fetchFn = vi.fn(async (_url: string) => jsonResponse(payload));
    await expect(new OpenErApiProvider(fetchFn).fetchLatest("us$/../x")).rejects.toBeInstanceOf(FxProviderError);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
