import { describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { db, makeUser } from "./helpers";
import { account } from "@/db/schema/accounts";
import { household } from "@/db/schema/identity";
import { jobLog } from "@/db/schema/ops";
import { bill, installmentPayment, installmentPlan, recurringOccurrence } from "@/db/schema/recurring";
import { transaction } from "@/db/schema/transactions";
import { addDays, daysInMonth, parseDate } from "@/lib/engine/cal";
import { todayInTz } from "@/lib/dates";
import { ConflictError, NotFoundError } from "@/server/errors";
import type { Context } from "@/server/context";
import { createBill, dueReminders, listBills, markPaid } from "@/server/services/bills";
import { createInstallmentPlan, listInstallmentPlans, markPaymentPosted, splitInstallments } from "@/server/services/installments";
import {
  autopostDue,
  confirmOccurrence,
  createTemplate,
  deleteTemplate,
  editOccurrence,
  generateOccurrences,
  listTemplates,
  listUpcoming,
  skipOccurrence,
  updateTemplate,
} from "@/server/services/recurring";
import { runForHouseholds, systemCtx } from "@/server/jobs/system";
import { purgeTrash } from "@/server/jobs/handlers";
import { deleteTransaction } from "@/server/services/transactions";

const today = todayInTz("UTC");

async function mkAccount(ctx: Context, name = "Checking", currency = "USD") {
  const [a] = await db.insert(account).values({ householdId: ctx.householdId, name, type: "bank", currency }).returning();
  return a;
}

async function occs(ctx: Context, templateId: string) {
  return db
    .select()
    .from(recurringOccurrence)
    .where(and(eq(recurringOccurrence.householdId, ctx.householdId), eq(recurringOccurrence.templateId, templateId)))
    .orderBy(recurringOccurrence.dueDate);
}

describe("recurring generation", () => {
  it("is idempotent", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const t = await createTemplate(ctx, {
      name: "Rent",
      type: "expense",
      rule: { freq: "monthly", interval: 1, start: today },
      amount: 100000,
      accountId: a.id,
    });
    const first = await occs(ctx, t.id);
    expect(first.length).toBeGreaterThanOrEqual(3);
    const again = await generateOccurrences(ctx, { templateId: t.id, horizonDays: 90 });
    expect(again.created).toBe(0);
    await generateOccurrences(ctx, { horizonDays: 90 });
    expect((await occs(ctx, t.id)).length).toBe(first.length);
    // A longer horizon only adds the tail.
    const longer = await generateOccurrences(ctx, { templateId: t.id, horizonDays: 400 });
    expect(longer.created).toBeGreaterThan(0);
    const all = await occs(ctx, t.id);
    expect(new Set(all.map((o) => o.dueDate)).size).toBe(all.length);
    expect(all.every((o) => o.status === "pending_confirm")).toBe(true);
  });

  it("clamps the 31st to month end without drifting", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const t = await createTemplate(ctx, {
      name: "Month end",
      type: "expense",
      rule: { freq: "monthly", interval: 1, byMonthDay: 31, start: today },
      amount: 5000,
      accountId: a.id,
    });
    await generateOccurrences(ctx, { templateId: t.id, horizonDays: 430 });
    const all = await occs(ctx, t.id);
    expect(all.length).toBeGreaterThan(12);
    for (const o of all) {
      const { y, m, d } = parseDate(o.dueDate);
      expect(d).toBe(daysInMonth(y, m));
    }
    // Months shorter than 31 days are present, so clamping was exercised.
    expect(all.some((o) => parseDate(o.dueDate).d < 31)).toBe(true);
  });

  it("regenerates when the rule changes and keeps posted history", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const t = await createTemplate(ctx, {
      name: "Gym",
      type: "expense",
      rule: { freq: "weekly", interval: 1, start: today },
      amount: 2000,
      accountId: a.id,
    });
    const [first] = await occs(ctx, t.id);
    await confirmOccurrence(ctx, { id: first.id });
    await updateTemplate(ctx, { id: t.id, rule: { freq: "monthly", interval: 1, start: today } });
    const after = await occs(ctx, t.id);
    expect(after.filter((o) => o.status === "posted")).toHaveLength(1);
    expect(after.length).toBeLessThan(8);
  });
});

describe("occurrences", () => {
  it("confirm creates a pending transaction and links it", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const t = await createTemplate(ctx, {
      name: "Phone",
      type: "expense",
      rule: { freq: "monthly", interval: 1, start: today },
      amount: 4500,
      accountId: a.id,
    });
    const [o] = await occs(ctx, t.id);
    const res = await confirmOccurrence(ctx, { id: o.id, amount: 4700 });
    const [tx] = await db.select().from(transaction).where(eq(transaction.id, res.transactionId));
    expect(tx.status).toBe("pending");
    expect(tx.amount).toBe(-4700n);
    expect(tx.date).toBe(o.dueDate);
    expect(tx.recurringOccurrenceId).toBe(o.id);
    expect(res.occurrence.status).toBe("posted");
    await expect(confirmOccurrence(ctx, { id: o.id })).rejects.toBeInstanceOf(ConflictError);
  });

  it("creates both legs for a transfer and sign-corrects income", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx, "Checking");
    const b = await mkAccount(ctx, "Savings");
    const tr = await createTemplate(ctx, {
      name: "Save",
      type: "transfer",
      rule: { freq: "monthly", interval: 1, start: today },
      amount: 30000,
      accountId: a.id,
      toAccountId: b.id,
    });
    const [o] = await occs(ctx, tr.id);
    const res = await confirmOccurrence(ctx, { id: o.id });
    expect(res.transactionIds).toHaveLength(2);
    const legs = await db.select().from(transaction).where(eq(transaction.recurringOccurrenceId, o.id));
    expect(legs.map((l) => l.amount).sort()).toEqual([-30000n, 30000n]);

    const inc = await createTemplate(ctx, {
      name: "Salary",
      type: "income",
      rule: { freq: "monthly", interval: 1, start: today },
      amount: -90000,
      accountId: a.id,
    });
    expect(inc.amount).toBe(90000n);
  });

  it("skip and edit work, edit rejects date clashes", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const t = await createTemplate(ctx, {
      name: "Daily",
      type: "expense",
      rule: { freq: "daily", interval: 1, start: today, count: 5 },
      amount: 100,
      accountId: a.id,
    });
    const [o1, o2] = await occs(ctx, t.id);
    const skipped = await skipOccurrence(ctx, { id: o1.id });
    expect(skipped.status).toBe("skipped");
    await expect(editOccurrence(ctx, { id: o2.id, date: o1.dueDate })).rejects.toBeInstanceOf(ConflictError);
    const edited = await editOccurrence(ctx, { id: o2.id, amount: 250, date: addDays(o2.dueDate, 20) });
    expect(edited.amount).toBe(-250n);
    const upcoming = await listUpcoming(ctx, { days: 60 });
    expect(upcoming.find((u) => u.id === o1.id)).toBeUndefined();
    expect(upcoming.find((u) => u.id === o2.id)?.amount).toBe(-250n);
  });

  it("autopost posts due auto_post occurrences only", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const auto = await createTemplate(ctx, {
      name: "Auto",
      type: "expense",
      rule: { freq: "weekly", interval: 1, start: today },
      amount: 1000,
      accountId: a.id,
      autoPost: true,
    });
    const manual = await createTemplate(ctx, {
      name: "Manual",
      type: "expense",
      rule: { freq: "weekly", interval: 1, start: today },
      amount: 1000,
      accountId: a.id,
    });
    const res = await autopostDue(ctx, { date: today });
    expect(res.failed).toEqual([]);
    expect(res.posted).toBe(1);
    expect((await occs(ctx, auto.id)).filter((o) => o.status === "posted")).toHaveLength(1);
    expect((await occs(ctx, manual.id)).filter((o) => o.status === "posted")).toHaveLength(0);
    expect((await autopostDue(ctx, { date: today })).posted).toBe(0);
  });
});

describe("bills", () => {
  it("creates bills per occurrence, remind, mark paid with a new transaction", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const due = addDays(today, 10);
    const res = await createBill(ctx, {
      name: "Electric",
      amount: 8000,
      accountId: a.id,
      rule: { freq: "monthly", interval: 1, start: due },
    });
    expect(res.length).toBeGreaterThanOrEqual(2);
    expect(res[0].reminderLeadDays).toEqual([7, 3, 1]);

    const r3 = await dueReminders(ctx, { date: addDays(due, -3) });
    expect(r3.map((r) => r.leadDays)).toEqual([3]);
    expect(await dueReminders(ctx, { date: addDays(due, -5) })).toEqual([]);

    const listed = await listBills(ctx, {});
    expect(listed).toHaveLength(1); // next instance only
    expect(listed[0].view).toBe("upcoming");

    const paid = await markPaid(ctx, { billId: listed[0].id });
    expect(paid.status).toBe("paid");
    const [tx] = await db.select().from(transaction).where(eq(transaction.id, paid.paidTransactionId!));
    expect(tx.amount).toBe(-8000n);
    await expect(markPaid(ctx, { billId: listed[0].id })).rejects.toBeInstanceOf(ConflictError);
    const next = await listBills(ctx, {});
    expect(next[0].id).not.toBe(listed[0].id);
    const [o] = await db.select().from(recurringOccurrence).where(eq(recurringOccurrence.id, listed[0].occurrenceId!));
    expect(o.status).toBe("posted");
  });

  it("one-off overdue and due statuses", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    await createBill(ctx, { name: "Late", amount: 100, accountId: a.id, dueDate: addDays(today, -2) });
    await createBill(ctx, { name: "Now", amount: 100, accountId: a.id, dueDate: today });
    const views = Object.fromEntries((await listBills(ctx, {})).map((b) => [b.name, b.view]));
    expect(views).toEqual({ Late: "overdue", Now: "due" });
  });
});

describe("installments", () => {
  it("puts the remainder in the last payment and archives when complete", async () => {
    expect(splitInstallments(1000n, 3)).toEqual([333n, 333n, 334n]);
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const plan = await createInstallmentPlan(ctx, {
      name: "Laptop",
      totalAmount: 100000,
      paymentCount: 3,
      firstDate: today,
      accountId: a.id,
    });
    expect(plan.payments.map((p) => p.amount)).toEqual([33333n, 33333n, 33334n]);
    expect(plan.payments.reduce((s, p) => s + p.amount, 0n)).toBe(100000n);

    let [view] = await listInstallmentPlans(ctx, {});
    expect(view.remainingBalance).toBe(100000n);
    expect(view.nextPayment?.sequence).toBe(1);

    const r1 = await markPaymentPosted(ctx, { paymentId: plan.payments[0].id });
    expect(r1.planCompleted).toBe(false);
    [view] = await listInstallmentPlans(ctx, {});
    expect(view.remainingBalance).toBe(66667n);
    expect(view.nextPayment?.sequence).toBe(2);
    const [tx] = await db.select().from(transaction).where(eq(transaction.id, r1.transactionId));
    expect(tx.amount).toBe(-33333n);

    await markPaymentPosted(ctx, { paymentId: plan.payments[1].id });
    const last = await markPaymentPosted(ctx, { paymentId: plan.payments[2].id });
    expect(last.planCompleted).toBe(true);
    expect(await listInstallmentPlans(ctx, {})).toHaveLength(0);
    const [row] = await db.select().from(installmentPlan).where(eq(installmentPlan.id, plan.id));
    expect(row.status).toBe("completed");
    await expect(markPaymentPosted(ctx, { paymentId: plan.payments[2].id })).rejects.toBeInstanceOf(ConflictError);
  });

  it("adds the fee to the first payment", async () => {
    const { ctx } = await makeUser();
    const a = await mkAccount(ctx);
    const plan = await createInstallmentPlan(ctx, {
      name: "Phone",
      totalAmount: 1000,
      paymentCount: 4,
      firstDate: today,
      accountId: a.id,
      feeAmount: 50,
    });
    expect(plan.payments.map((p) => p.amount)).toEqual([300n, 250n, 250n, 250n]);
  });
});

describe("jobs", () => {
  it("systemCtx is a system owner context and runs are logged", async () => {
    const { ctx } = await makeUser();
    const sys = await systemCtx(ctx.householdId);
    expect(sys).toMatchObject({ actor: "system", role: "owner", householdId: ctx.householdId });
    await runForHouseholds("test.job", async () => ({ ok: true }));
    const logs = await db
      .select()
      .from(jobLog)
      .where(and(eq(jobLog.householdId, ctx.householdId), eq(jobLog.name, "test.job")));
    expect(logs).toHaveLength(1);
    expect(logs[0].status).toBe("succeeded");
  });

  it("trash purge removes only old soft-deleted rows of its own household", async () => {
    const { ctx } = await makeUser();
    const other = await makeUser();
    const a = await mkAccount(ctx);
    const b = await mkAccount(other.ctx);
    const mk = async (c: Context, acc: string) => {
      const { createTransaction } = await import("@/server/services/transactions");
      return createTransaction(c, { accountId: acc, date: today, amount: -100 });
    };
    const old = await mk(ctx, a.id);
    const fresh = await mk(ctx, a.id);
    const theirs = await mk(other.ctx, b.id);
    for (const [c, t] of [[ctx, old], [ctx, fresh], [other.ctx, theirs]] as const) {
      await deleteTransaction(c, { id: t.id });
    }
    const longAgo = new Date(Date.now() - 60 * 86_400_000);
    await db.update(transaction).set({ deletedAt: longAgo }).where(eq(transaction.id, old.id));
    await db.update(transaction).set({ deletedAt: longAgo }).where(eq(transaction.id, theirs.id));

    const res = await purgeTrash(ctx);
    expect(res.purged).toBe(1);
    const left = await db.select({ id: transaction.id }).from(transaction).where(eq(transaction.householdId, ctx.householdId));
    expect(left.map((l) => l.id)).toEqual([fresh.id]);
    // Other household untouched.
    const [theirsRow] = await db.select({ id: transaction.id }).from(transaction).where(eq(transaction.id, theirs.id));
    expect(theirsRow).toBeDefined();
    const [hh] = await db.select({ d: household.trashRetentionDays }).from(household).where(eq(household.id, ctx.householdId));
    expect(hh.d).toBe(30);
  });
});

describe("tenant isolation", () => {
  it("household B cannot touch household A recurring data", async () => {
    const A = await makeUser();
    const B = await makeUser();
    const a = await mkAccount(A.ctx);
    const t = await createTemplate(A.ctx, {
      name: "Private",
      type: "expense",
      rule: { freq: "monthly", interval: 1, start: today },
      amount: 100,
      accountId: a.id,
    });
    const [o] = await occs(A.ctx, t.id);
    const bl = await createBill(A.ctx, { name: "Bill", amount: 100, accountId: a.id, dueDate: today });
    const plan = await createInstallmentPlan(A.ctx, {
      name: "P",
      totalAmount: 100,
      paymentCount: 2,
      firstDate: today,
      accountId: a.id,
    });

    expect(await listTemplates(B.ctx, {})).toEqual([]);
    expect(await listUpcoming(B.ctx, { days: 90 })).toEqual([]);
    await expect(updateTemplate(B.ctx, { id: t.id, name: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteTemplate(B.ctx, { id: t.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(generateOccurrences(B.ctx, { templateId: t.id, horizonDays: 90 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(confirmOccurrence(B.ctx, { id: o.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(skipOccurrence(B.ctx, { id: o.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(editOccurrence(B.ctx, { id: o.id, amount: 5 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(markPaid(B.ctx, { billId: bl[0].id, accountId: a.id })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listBills(B.ctx, {})).toEqual([]);
    await expect(markPaymentPosted(B.ctx, { paymentId: plan.payments[0].id })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listInstallmentPlans(B.ctx, {})).toEqual([]);
    // B cannot reference A's account.
    await expect(
      createTemplate(B.ctx, {
        name: "Steal",
        type: "expense",
        rule: { freq: "monthly", interval: 1, start: today },
        amount: 1,
        accountId: a.id,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);

    // A's data is intact.
    const still = await db
      .select()
      .from(bill)
      .where(and(eq(bill.householdId, A.ctx.householdId), isNull(bill.deletedAt)));
    expect(still).toHaveLength(1);
    const pays = await db.select().from(installmentPayment).where(eq(installmentPayment.planId, plan.id));
    expect(pays.every((p) => p.status === "scheduled")).toBe(true);
  });
});
