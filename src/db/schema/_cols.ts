import { bigint, customType, uuid } from "drizzle-orm/pg-core";
import { household } from "./identity";

/** Required tenant column. */
export const householdId = () =>
  uuid("household_id")
    .notNull()
    .references(() => household.id);

/** Signed minor-unit money column (bigint). Pair with a `currency` text column. */
export const minor = (name: string) => bigint(name, { mode: "bigint" });

/** Encrypted blob (app-level encryption, PRD 10.4). */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const FX_SOURCES = ["auto", "manual"] as const;
export type FxSource = (typeof FX_SOURCES)[number];
