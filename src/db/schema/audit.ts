import { index, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id } from "./_helpers";
import { household } from "./identity";

export const ACTORS = ["user", "agent", "system"] as const;
export type Actor = (typeof ACTORS)[number];
export const OPS = ["create", "update", "delete", "restore"] as const;
export type Op = (typeof OPS)[number];

/** One per service call that writes (later also per agent run / bulk op). */
export const changeSet = pgTable(
  "change_set",
  {
    id: id(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id),
    actor: text("actor", { enum: ACTORS }).notNull(),
    userId: uuid("user_id"),
    /** service name, e.g. "household.update" */
    label: text("label").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("change_set_household_idx").on(t.householdId, t.createdAt)],
);

export const changeRecord = pgTable(
  "change_record",
  {
    id: id(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id),
    changeSetId: uuid("change_set_id")
      .notNull()
      .references(() => changeSet.id),
    entity: text("entity").notNull(),
    entityId: uuid("entity_id").notNull(),
    op: text("op", { enum: OPS }).notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    actor: text("actor", { enum: ACTORS }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("change_record_entity_idx").on(t.householdId, t.entity, t.entityId),
    index("change_record_set_idx").on(t.changeSetId),
  ],
);
