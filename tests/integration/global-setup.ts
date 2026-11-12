import postgres from "postgres";
import { runMigrations } from "../../src/db/migrate";

const DEFAULT_URL = "postgres://networthless:networthless@localhost:5433/networthless_test";

/** Drops and recreates the public + drizzle schemas, then migrates fresh. */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? DEFAULT_URL;
  // Create the test database if missing, so parallel workers can each use their own.
  const dbName = new URL(url).pathname.slice(1);
  const admin = postgres(url.replace(/\/[^/?]+(\?|$)/, "/postgres$1"), { max: 1, onnotice: () => {} });
  try {
    const exists = await admin`select 1 from pg_database where datname = ${dbName}`;
    if (exists.length === 0) await admin.unsafe(`create database "${dbName}"`);
  } finally {
    await admin.end();
  }
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`drop schema if exists public cascade`;
    await sql`drop schema if exists drizzle cascade`;
    await sql`create schema public`;
  } finally {
    await sql.end();
  }
  await runMigrations(url);
}
