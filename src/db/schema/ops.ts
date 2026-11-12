import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, id } from "./_helpers";
import { bytea, householdId } from "./_cols";
import { household, user } from "./identity";

export const BACKUP_STATUSES = ["running", "succeeded", "failed"] as const;

export const backupRun = pgTable(
  "backup_run",
  {
    id: id(),
    householdId: uuid("household_id").references(() => household.id),
    status: text("status", { enum: BACKUP_STATUSES }).notNull().default("running"),
    path: text("path"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("backup_run_started_idx").on(t.startedAt)],
);

export const attachment = pgTable(
  "attachment",
  {
    id: id(),
    householdId: householdId(),
    /** FK-less to avoid a cycle with transaction. */
    transactionId: uuid("transaction_id"),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    /** Path under the encrypted attachment volume. */
    storageKey: text("storage_key").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => user.id),
    createdAt: createdAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index("attachment_household_transaction_idx").on(t.householdId, t.transactionId),
    index("attachment_household_sha_idx").on(t.householdId, t.sha256),
  ],
);

export const totpSecret = pgTable(
  "totp_secret",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    encryptedSecret: bytea("encrypted_secret").notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    /** Last accepted time step, blocks replay. */
    lastUsedStep: bigint("last_used_step", { mode: "number" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("totp_secret_user_uq").on(t.userId)],
);

export const recoveryCode = pgTable(
  "recovery_code",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("recovery_code_user_idx").on(t.userId)],
);

export const JOB_STATUSES = ["running", "succeeded", "failed"] as const;

export const jobLog = pgTable(
  "job_log",
  {
    id: id(),
    householdId: uuid("household_id").references(() => household.id),
    name: text("name").notNull(),
    status: text("status", { enum: JOB_STATUSES }).notNull().default("running"),
    attempt: integer("attempt").notNull().default(1),
    error: text("error"),
    meta: jsonb("meta"),
    redacted: boolean("redacted").notNull().default(true),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("job_log_name_started_idx").on(t.name, t.startedAt), index("job_log_household_idx").on(t.householdId, t.startedAt)],
);
