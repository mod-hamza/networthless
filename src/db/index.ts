import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return url;
}

export function createDb(url: string, opts: { max?: number } = {}) {
  const client = postgres(url, { max: opts.max ?? 10, onnotice: () => {} });
  return { client, db: drizzle(client, { schema }) };
}

export type Db = ReturnType<typeof createDb>["db"];
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// One client per process (survives Next dev HMR).
const g = globalThis as unknown as { __nwDb?: ReturnType<typeof createDb> };

function instance() {
  if (!g.__nwDb) g.__nwDb = createDb(databaseUrl());
  return g.__nwDb;
}

/** Lazy so importing this module never needs DATABASE_URL (e.g. during `next build`). */
export const db: Db = new Proxy({} as Db, {
  get(_t, prop) {
    const d = instance().db as unknown as Record<string | symbol, unknown>;
    const v = d[prop];
    return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(d) : v;
  },
});

export async function closeDb() {
  if (g.__nwDb) {
    await g.__nwDb.client.end();
    g.__nwDb = undefined;
  }
}
