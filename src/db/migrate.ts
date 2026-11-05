import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { CURRENCIES } from "./currencies";
import { createDb } from "./index";
import { currency } from "./schema";

const LOCK_KEY = 727_001; // arbitrary app-wide advisory lock id

/** Apply migrations then seed reference data. Safe to run concurrently and repeatedly. */
export async function runMigrations(url: string, migrationsFolder = path.resolve(process.cwd(), "drizzle")) {
  const { client, db } = createDb(url, { max: 1 });
  try {
    await client`select pg_advisory_lock(${LOCK_KEY})`;
    try {
      await migrate(db, { migrationsFolder });
      await db
        .insert(currency)
        .values(CURRENCIES)
        .onConflictDoUpdate({
          target: currency.code,
          set: { decimals: sql`excluded.decimals`, name: sql`excluded.name`, symbol: sql`excluded.symbol` },
        });
    } finally {
      await client`select pg_advisory_unlock(${LOCK_KEY})`;
    }
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }
  runMigrations(url)
    .then(() => console.log("migrations applied"))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
