import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { makeUser, db } from "./helpers";
import { account } from "@/db/schema/accounts";
import { transaction } from "@/db/schema/transactions";
import { transactionTemplate } from "@/db/schema/reporting";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import type { Context } from "@/server/context";
import {
  createTemplate,
  deleteTemplate,
  listTemplates,
  useTemplate,
} from "@/server/services/templates";

async function mkAccount(ctx: Context, name = "Cash") {
  const [a] = await db
    .insert(account)
    .values({ householdId: ctx.householdId, name, type: "cash", currency: "USD" })
    .returning();
  return a;
}

describe("templates", () => {
  it("creates, lists and uses a template; use creates a signed transaction", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);

    const tpl = await createTemplate(ctx, { name: "Usual coffee", amount: -450, accountId: a.id, payeeName: "Starbucks" });
    expect(tpl.amount).toBe("-450");
    expect(tpl.payeeName).toBe("Starbucks");

    const list = await listTemplates(ctx, {});
    expect(list.map((t) => t.id)).toEqual([tpl.id]);

    const tx = await useTemplate(ctx, { templateId: tpl.id, date: "2025-03-02" });
    expect(tx.amount).toBe(-450n);
    expect(tx.date).toBe("2025-03-02");
    expect(tx.accountId).toBe(a.id);
  });

  it("use without a date falls back to a valid calendar date", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const tpl = await createTemplate(ctx, { name: "Rent", amount: -100000, accountId: a.id });
    const tx = await useTemplate(ctx, { templateId: tpl.id });
    expect(tx.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("rejects zero amount, bad date and missing name", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    await expect(createTemplate(ctx, { name: "Zero", amount: 0, accountId: a.id })).rejects.toThrow(ValidationError);
    await expect(createTemplate(ctx, { name: "  ", amount: -100, accountId: a.id })).rejects.toThrow(ValidationError);
    const tpl = await createTemplate(ctx, { name: "Ok", amount: -100, accountId: a.id });
    await expect(useTemplate(ctx, { templateId: tpl.id, date: "2025-02-30" })).rejects.toThrow(ValidationError);
  });

  it("delete is soft: template disappears and can no longer be used", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const tpl = await createTemplate(ctx, { name: "Gone", amount: -200, accountId: a.id });
    await deleteTemplate(ctx, { id: tpl.id });
    expect(await listTemplates(ctx, {})).toEqual([]);
    await expect(useTemplate(ctx, { templateId: tpl.id, date: "2025-03-02" })).rejects.toThrow(NotFoundError);

    const [row] = await db.select().from(transactionTemplate).where(eq(transactionTemplate.id, tpl.id));
    expect(row?.deletedAt).not.toBeNull();
  });

  it("viewer cannot create or delete templates", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const viewer = { ...ctx, role: "viewer" as const };
    await expect(createTemplate(viewer, { name: "No", amount: -100, accountId: a.id })).rejects.toThrow(ForbiddenError);
    const tpl = await createTemplate(ctx, { name: "Yes", amount: -100, accountId: a.id });
    await expect(deleteTemplate(viewer, { id: tpl.id })).rejects.toThrow(ForbiddenError);
  });

  it("tenant isolation: household B cannot see, use, delete, or attach templates to A's data", async () => {
    const { ctx: a } = await makeUser();
    const { ctx: b } = await makeUser();
    const aAccount = await mkAccount(a, "A cash");
    const tpl = await createTemplate(a, { name: "A secret", amount: -999, accountId: aAccount.id, payeeName: "A payee" });

    expect(await listTemplates(b, {})).toEqual([]);

    await expect(useTemplate(b, { templateId: tpl.id, date: "2025-03-02" })).rejects.toThrow(NotFoundError);
    await expect(deleteTemplate(b, { id: tpl.id })).rejects.toThrow(NotFoundError);

    // Still alive for A after B's attempts.
    expect((await listTemplates(a, {})).map((t) => t.id)).toEqual([tpl.id]);

    await expect(createTemplate(b, { name: "Steal", amount: -1, accountId: aAccount.id })).rejects.toThrow(NotFoundError);

    const rowsInB = await db.select().from(transaction).where(eq(transaction.householdId, b.householdId));
    expect(rowsInB).toHaveLength(0);
  });
});
