import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db } from "@/db";

export const dynamic = "force-dynamic";

/** Ready = DB reachable and every migration in drizzle/meta/_journal.json is applied. */
export async function GET() {
  try {
    await db.execute(sql`select 1`);
    const journal = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8"),
    ) as { entries: unknown[] };
    const rows = await db.execute<{ n: string }>(sql`select count(*)::text as n from drizzle.__drizzle_migrations`);
    const applied = Number(rows[0]?.n ?? 0);
    if (applied < journal.entries.length) {
      return Response.json({ status: "migrating", applied, expected: journal.entries.length }, { status: 503 });
    }
    return Response.json({ status: "ready", migrations: applied });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503 });
  }
}
