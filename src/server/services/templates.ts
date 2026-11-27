import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { account } from "@/db/schema/accounts";
import { category, tag } from "@/db/schema/categorization";
import { household } from "@/db/schema/identity";
import { currency } from "@/db/schema/money";
import { transactionTemplate } from "@/db/schema/reporting";
import { todayInTz } from "@/lib/dates";
import type { Context } from "../context";
import { NotFoundError, ValidationError } from "../errors";
import { defineService } from "../service";
import { createTransaction } from "./transactions";

/* Template = saved partial transaction. Payload stores amount as signed minor-unit string. */

const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Invalid date");

const minorStr = z
  .union([z.bigint(), z.number().int(), z.string().regex(/^-?\d+$/, "Amount must be integer minor units")])
  .transform((v) => v.toString())
  .refine((v) => v !== "0", "Amount cannot be zero");

const payloadSchema = z.object({
  accountId: z.uuid(),
  amount: z.string().regex(/^-?\d+$/),
  payeeName: z.string().optional(),
  categoryId: z.uuid().nullable().optional(),
  tagIds: z.array(z.uuid()).optional(),
});
type TemplatePayload = z.infer<typeof payloadSchema>;

export type TemplateView = {
  id: string;
  name: string;
  accountId: string;
  amount: string;
  payeeName: string | null;
  categoryId: string | null;
  tagIds: string[];
};

function toView(row: { id: string; name: string; payload: unknown }): TemplateView | null {
  const p = payloadSchema.safeParse(row.payload);
  if (!p.success) return null;
  return {
    id: row.id,
    name: row.name,
    accountId: p.data.accountId,
    amount: p.data.amount,
    payeeName: p.data.payeeName ?? null,
    categoryId: p.data.categoryId ?? null,
    tagIds: p.data.tagIds ?? [],
  };
}

async function assertAccount(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.householdId, ctx.householdId), eq(account.id, id), isNull(account.deletedAt)));
  if (!row) throw new NotFoundError("Account not found");
}

async function assertCategory(tx: Tx, ctx: Context, id: string) {
  const [row] = await tx
    .select({ id: category.id })
    .from(category)
    .where(and(eq(category.householdId, ctx.householdId), eq(category.id, id), isNull(category.deletedAt)));
  if (!row) throw new NotFoundError("Category not found");
}

async function assertTags(tx: Tx, ctx: Context, ids: string[]) {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return;
  const rows = await tx
    .select({ id: tag.id })
    .from(tag)
    .where(and(eq(tag.householdId, ctx.householdId), isNull(tag.deletedAt)));
  const owned = new Set(rows.map((r) => r.id));
  if (wanted.some((id) => !owned.has(id))) throw new NotFoundError("Tag not found");
}

export const createTemplate = defineService({
  name: "template.create",
  action: "template.create",
  write: true,
  input: z.object({
    name: z.string().trim().min(1, "Name is required").max(60),
    /** Signed minor units in the account currency. */
    amount: minorStr,
    accountId: z.uuid(),
    payeeName: z.string().trim().min(1).max(120).optional(),
    categoryId: z.uuid().nullable().optional(),
    tagIds: z.array(z.uuid()).max(50).optional(),
  }),
  async handler(ctx, input, tx, { record }) {
    await assertAccount(tx, ctx, input.accountId);
    if (input.categoryId) await assertCategory(tx, ctx, input.categoryId);
    await assertTags(tx, ctx, input.tagIds ?? []);

    const payload: TemplatePayload = {
      accountId: input.accountId,
      amount: input.amount,
      payeeName: input.payeeName,
      categoryId: input.categoryId ?? null,
      tagIds: input.tagIds ?? [],
    };
    const [row] = await tx
      .insert(transactionTemplate)
      .values({ householdId: ctx.householdId, name: input.name, payload })
      .returning();
    await record("transaction_template", row.id, "create", null, row);

    const view = toView(row);
    if (!view) throw new ValidationError("Template could not be saved");
    return view;
  },
});

export const listTemplates = defineService({
  name: "template.list",
  action: "template.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const rows = await tx
      .select({ id: transactionTemplate.id, name: transactionTemplate.name, payload: transactionTemplate.payload })
      .from(transactionTemplate)
      .where(and(eq(transactionTemplate.householdId, ctx.householdId), isNull(transactionTemplate.deletedAt)))
      .orderBy(asc(transactionTemplate.sortOrder), asc(transactionTemplate.createdAt));
    return rows.map(toView).filter((v): v is TemplateView => v !== null);
  },
});

export const getTemplate = defineService({
  name: "template.get",
  action: "template.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    const [row] = await tx
      .select({ id: transactionTemplate.id, name: transactionTemplate.name, payload: transactionTemplate.payload })
      .from(transactionTemplate)
      .where(
        and(
          eq(transactionTemplate.householdId, ctx.householdId),
          eq(transactionTemplate.id, input.id),
          isNull(transactionTemplate.deletedAt),
        ),
      );
    const view = row ? toView(row) : null;
    if (!view) throw new NotFoundError("Template not found");
    return view;
  },
});

export const deleteTemplate = defineService({
  name: "template.delete",
  action: "template.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx
      .select()
      .from(transactionTemplate)
      .where(
        and(
          eq(transactionTemplate.householdId, ctx.householdId),
          eq(transactionTemplate.id, input.id),
          isNull(transactionTemplate.deletedAt),
        ),
      );
    if (!before) throw new NotFoundError("Template not found");
    const now = new Date();
    const [after] = await tx
      .update(transactionTemplate)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(transactionTemplate.householdId, ctx.householdId), eq(transactionTemplate.id, input.id)))
      .returning();
    await record("transaction_template", input.id, "delete", before, after);
    return { id: input.id };
  },
});

/** Today in the household time zone, as YYYY-MM-DD. */
export const householdToday = defineService({
  name: "household.today",
  action: "household.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    const [hh] = await tx
      .select({ timezone: household.timezone })
      .from(household)
      .where(eq(household.id, ctx.householdId));
    return todayInTz(hh?.timezone ?? "UTC");
  },
});

/** Currency decimals for an account the household owns. Turns decimal input into minor units. */
export const accountDecimals = defineService({
  name: "account.decimals",
  action: "account.read",
  write: false,
  input: z.object({ accountId: z.uuid() }),
  async handler(ctx, input, tx) {
    const [row] = await tx
      .select({ decimals: currency.decimals })
      .from(account)
      .innerJoin(currency, eq(currency.code, account.currency))
      .where(and(eq(account.householdId, ctx.householdId), eq(account.id, input.accountId), isNull(account.deletedAt)));
    if (!row) throw new NotFoundError("Account not found");
    return row.decimals;
  },
});

const useTemplateInput = z.object({ templateId: z.uuid(), date: dateStr.optional() });

/** Create a transaction from a template. Date defaults to today in the household time zone. */
export async function useTemplate(ctx: Context, rawInput: z.input<typeof useTemplateInput>) {
  const parsed = useTemplateInput.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Invalid input");
  const tpl = await getTemplate(ctx, { id: parsed.data.templateId });
  const date = parsed.data.date ?? (await householdToday(ctx, {}));
  return createTransaction(ctx, {
    accountId: tpl.accountId,
    date,
    amount: tpl.amount,
    payeeName: tpl.payeeName ?? undefined,
    categoryId: tpl.categoryId,
    tagIds: tpl.tagIds,
  });
}
