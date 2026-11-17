import { z } from "zod";

/** Latest daily rates for one base currency. rates[X] = units of X per 1 unit of base (decimal string). */
export type FxLatest = { date: string; rates: Record<string, string> };

export interface FxRateProvider {
  readonly name: string;
  fetchLatest(base: string): Promise<FxLatest>;
}

export class FxProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FxProviderError";
  }
}

export type FetchLike = (url: string) => Promise<Response>;

const payloadSchema = z.object({
  result: z.string(),
  time_last_update_unix: z.number(),
  rates: z.record(z.string(), z.number()),
});

/** open.er-api.com, keyless, covers AED. Fetch is injectable for tests. */
export class OpenErApiProvider implements FxRateProvider {
  readonly name = "open.er-api";
  private readonly fetchFn: FetchLike;
  private readonly baseUrl: string;

  constructor(fetchFn?: FetchLike, baseUrl = "https://open.er-api.com/v6/latest") {
    this.fetchFn = fetchFn ?? ((url) => fetch(url));
    this.baseUrl = baseUrl;
  }

  async fetchLatest(base: string): Promise<FxLatest> {
    const code = base.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) throw new FxProviderError(`Invalid base currency: ${base}`);

    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}/${code}`);
    } catch (e) {
      throw new FxProviderError(`open.er-api request failed: ${(e as Error).message}`);
    }
    if (!res.ok) throw new FxProviderError(`open.er-api responded ${res.status}`);

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new FxProviderError("open.er-api returned invalid JSON");
    }
    const parsed = payloadSchema.safeParse(body);
    if (!parsed.success || parsed.data.result !== "success") {
      throw new FxProviderError("Unexpected open.er-api response");
    }

    const date = new Date(parsed.data.time_last_update_unix * 1000).toISOString().slice(0, 10);
    const rates = Object.fromEntries(Object.entries(parsed.data.rates).map(([k, v]) => [k, v.toFixed(12)]));
    return { date, rates };
  }
}
