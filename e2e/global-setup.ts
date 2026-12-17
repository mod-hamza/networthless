import postgres from "postgres";
import { runMigrations } from "../src/db/migrate";

const ADMIN = "postgres://networthless:networthless@localhost:5433/networthless";
const E2E = "postgres://networthless:networthless@localhost:5433/networthless_e2e";

export default async function globalSetup() {
  const admin = postgres(ADMIN, { max: 1 });
  try {
    const rows = await admin`select 1 from pg_database where datname = 'networthless_e2e'`;
    if (rows.length === 0) await admin.unsafe("create database networthless_e2e");
  } finally {
    await admin.end();
  }
  await runMigrations(process.env.DATABASE_URL_E2E ?? E2E);
}
