import { date, index, integer, numeric, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, id } from "./_helpers";

/** Reference data, global (no household_id). Seeded by src/db/migrate.ts. */
export const currency = pgTable("currency", {
  code: text("code").primaryKey(),
  decimals: integer("decimals").notNull(),
  name: text("name").notNull(),
  symbol: text("symbol").notNull(),
});

/** Daily FX history, global. rate = units of `to` per 1 unit of `from`, decimal string. */
export const fxRate = pgTable(
  "fx_rate",
  {
    id: id(),
    date: date("date", { mode: "string" }).notNull(),
    from: text("from_currency").notNull(),
    to: text("to_currency").notNull(),
    rate: numeric("rate", { precision: 28, scale: 12 }).notNull(),
    source: text("source", { enum: ["auto", "manual"] })
      .notNull()
      .default("auto"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("fx_rate_date_pair_uq").on(t.date, t.from, t.to),
    index("fx_rate_pair_date_idx").on(t.from, t.to, t.date),
  ],
);
