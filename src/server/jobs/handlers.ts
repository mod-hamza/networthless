import { snapshotAllHouseholds } from "@/server/services/networth";
import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { household } from "@/db/schema/identity";
import { goalContribution } from "@/db/schema/planning";
import { bill, installmentPayment, recurringOccurrence, subscriptionPrice } from "@/db/schema/recurring";
import { transaction, transactionSplit, transactionTag } from "@/db/schema/transactions";
import type { Context } from "@/server/context";
import { dueReminders, listBills } from "@/server/services/bills";
import { refreshRates } from "@/server/services/fx";
import { deliverPending } from "@/server/services/notifications";
import { archiveCompletedPlans } from "@/server/services/installments";
import { autopostDue, generateOccurrences } from "@/server/services/recurring";
import { detectPriceChange, detectSubscriptions, recentExpenseIds } from "@/server/services/subscriptions";
import { emitEvent } from "./events";
import { register } from "./registry";
import { runForHouseholds } from "./system";

const CHUNK = 500;

/**
 * Hard delete soft-deleted transactions older than the household retention, with their splits and
 * tags. FK references from other tables are nulled first. Every statement is household-scoped.
 */
export async function purgeTrash(ctx: Context, now = new Date()): Promise<{ purged: number }> {
  const h = ctx.householdId;
  const [hh] = await db
    .select({ days: household.trashRetentionDays })
    .from(household)
    .where(and(eq(household.id, h), isNull(household.deletedAt)));
  if (!hh) return { purged: 0 };
  const cutoff = new Date(now.getTime() - hh.days * 86_400_000);
  const rows = await db
    .select({ id: transaction.id })
    .from(transaction)
    .where(and(eq(transaction.householdId, h), lt(transaction.deletedAt, cutoff)));
  const ids = rows.map((r) => r.id);
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    await db.transaction(async (tx) => {
      await tx
        .update(recurringOccurrence)
        .set({ transactionId: null })
        .where(and(eq(recurringOccurrence.householdId, h), inArray(recurringOccurrence.transactionId, part)));
      await tx
        .update(bill)
        .set({ paidTransactionId: null })
        .where(and(eq(bill.householdId, h), inArray(bill.paidTransactionId, part)));
      await tx
        .update(subscriptionPrice)
        .set({ transactionId: null })
        .where(and(eq(subscriptionPrice.householdId, h), inArray(subscriptionPrice.transactionId, part)));
      await tx
        .update(installmentPayment)
        .set({ transactionId: null })
        .where(and(eq(installmentPayment.householdId, h), inArray(installmentPayment.transactionId, part)));
      await tx
        .update(goalContribution)
        .set({ transactionId: null })
        .where(and(eq(goalContribution.householdId, h), inArray(goalContribution.transactionId, part)));
      await tx
        .update(transaction)
        .set({ linkedToTransactionId: null })
        .where(and(eq(transaction.householdId, h), inArray(transaction.linkedToTransactionId, part)));
      await tx
        .update(transaction)
        .set({ refundOfTransactionId: null })
        .where(and(eq(transaction.householdId, h), inArray(transaction.refundOfTransactionId, part)));
      await tx
        .delete(transactionTag)
        .where(and(eq(transactionTag.householdId, h), inArray(transactionTag.transactionId, part)));
      await tx
        .delete(transactionSplit)
        .where(and(eq(transactionSplit.householdId, h), inArray(transactionSplit.transactionId, part)));
      await tx.delete(transaction).where(and(eq(transaction.householdId, h), inArray(transaction.id, part)));
    });
  }
  return { purged: ids.length };
}

/** Job names and UTC cron schedules. */
export const JOBS = {
  "fx.refresh": "0 2 * * *",
  "recurring.generate": "30 1 * * *",
  "recurring.autopost": "5 * * * *",
  "bills.remind": "0 7 * * *",
  "subscriptions.detect": "0 4 * * 1",
  "trash.purge": "30 3 * * *",
  "installments.archive": "45 3 * * *",
  "notify.deliver": "* * * * *",
} as const;

register("fx.refresh", JOBS["fx.refresh"], () => runForHouseholds("fx.refresh", (ctx) => refreshRates(ctx, {})));

register("recurring.generate", JOBS["recurring.generate"], () =>
  runForHouseholds("recurring.generate", (ctx) => generateOccurrences(ctx, { horizonDays: 90 })),
);

register("recurring.autopost", JOBS["recurring.autopost"], () =>
  runForHouseholds("recurring.autopost", (ctx) => autopostDue(ctx)),
);

register("bills.remind", JOBS["bills.remind"], () =>
  runForHouseholds("bills.remind", async (ctx) => {
    const reminders = await dueReminders(ctx, {});
    for (const r of reminders) {
      await emitEvent(ctx.householdId, {
        type: "bill_due",
        title: r.leadDays === 0 ? `${r.name} is due today` : `${r.name} is due in ${r.leadDays} day${r.leadDays === 1 ? "" : "s"}`,
        body: `Due ${r.dueDate}`,
        url: "/bills",
        dedupeKey: `${r.billId}:${r.leadDays}`,
      });
    }
    const overdue = (await listBills(ctx, {})).filter((b) => b.view === "overdue");
    for (const b of overdue) {
      await emitEvent(ctx.householdId, {
        type: "bill_overdue",
        title: `${b.name} is overdue`,
        body: `Was due ${b.dueDate}`,
        url: "/bills",
        dedupeKey: b.id,
      });
    }
    return { reminders: reminders.length, overdue: overdue.length };
  }),
);

register("subscriptions.detect", JOBS["subscriptions.detect"], () =>
  runForHouseholds("subscriptions.detect", async (ctx) => {
    const suggestions = await detectSubscriptions(ctx, {});
    let priceChanges = 0;
    for (const id of await recentExpenseIds(ctx, { days: 35 })) {
      const ev = await detectPriceChange(ctx, { transactionId: id });
      if (ev) {
        priceChanges++;
        await emitEvent(ctx.householdId, {
          type: "subscription_price_change",
          title: `${ev.name} changed price`,
          body: `Charged on ${ev.date}`,
          url: "/subscriptions",
          dedupeKey: ev.transactionId,
        });
      }
    }
    return { suggestions: suggestions.length, priceChanges };
  }),
);

register("trash.purge", JOBS["trash.purge"], () => runForHouseholds("trash.purge", (ctx) => purgeTrash(ctx)));

register("installments.archive", JOBS["installments.archive"], () =>
  runForHouseholds("installments.archive", (ctx) => archiveCompletedPlans(ctx, {})),
);

// Global (not per household): delivery rows already carry their household.
register("notify.deliver", JOBS["notify.deliver"], () => deliverPending());

register("networth.snapshot", "30 0 * * *", async () => {
  await snapshotAllHouseholds();
});
