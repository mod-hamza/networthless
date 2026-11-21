import { and, desc, eq, ilike, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { account } from "@/db/schema/accounts";
import { category, payee, tag } from "@/db/schema/categorization";
import { currency } from "@/db/schema/money";
import { contact, project } from "@/db/schema/shared";
import { transaction, transactionTag } from "@/db/schema/transactions";
import { defineService } from "../service";

function likePattern(q: string) {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export type SearchHit = { id: string; label: string; sub: string | null; score: number };

export const globalSearch = defineService({
  name: "search.global",
  action: "search.read",
  write: false,
  input: z.object({
    q: z.string().trim().min(1).max(200),
    /** Max hits per entity type. */
    limit: z.number().int().min(1).max(50).default(5),
  }),
  async handler(ctx, input, tx) {
    const { q, limit } = input;
    const p = likePattern(q);
    const hh = ctx.householdId;
    const agent = ctx.actor === "agent";

    const named = (col: PgColumn): { match: SQL; score: SQL<number> } => ({
      match: or(ilike(col, p), sql`similarity(${col}, ${q}) > 0.3`)!,
      score: sql<number>`similarity(${col}, ${q})`,
    });

    const hits = (rows: { id: string; label: string; sub: string | null; score: number }[]): SearchHit[] =>
      rows.map((r) => ({ id: r.id, label: r.label, sub: r.sub, score: Number(r.score) }));

    // Transactions: payee, notes, raw payee, tag names, exact amount.
    const txText = or(
      ilike(transaction.notes, p),
      ilike(transaction.rawPayee, p),
      ilike(payee.name, p),
      sql`similarity(${payee.name}, ${q}) > 0.3`,
      sql`exists (select 1 from ${transactionTag} join ${tag} on ${tag.id} = ${transactionTag.tagId} where ${transactionTag.transactionId} = ${transaction.id} and ${tag.name} ilike ${p})`,
    )!;
    const numeric = /^-?\d+([.,]\d+)?$/.test(q) ? q.replace(",", ".") : null;
    const txMatch = numeric
      ? or(txText, sql`abs(${transaction.amount})::numeric = abs(${numeric}::numeric) * power(10, ${currency.decimals})`)!
      : txText;
    const txScore = sql<number>`greatest(similarity(coalesce(${transaction.notes}, ''), ${q}), similarity(coalesce(${transaction.rawPayee}, ''), ${q}), similarity(coalesce(${payee.name}, ''), ${q}))`;

    const pn = named(payee.name);
    const cn = named(category.name);
    const an = named(account.name);
    const kn = named(contact.name);
    const jn = named(project.name);

    const [txRows, payeeRows, catRows, acctRows, contactRows, projectRows] = await Promise.all([
      tx
        .select({
          id: transaction.id,
          label: sql<string>`coalesce(${payee.name}, ${transaction.rawPayee}, ${transaction.notes}, ${transaction.date}::text)`,
          sub: sql<string | null>`${transaction.date}::text`,
          score: txScore,
        })
        .from(transaction)
        .innerJoin(currency, eq(currency.code, transaction.currency))
        .leftJoin(payee, eq(payee.id, transaction.payeeId))
        .where(
          and(
            eq(transaction.householdId, hh),
            isNull(transaction.deletedAt),
            ne(transaction.status, "draft"),
            agent
              ? sql`${transaction.accountId} in (select ${account.id} from ${account} where ${account.householdId} = ${hh} and ${account.agentVisible} = true)`
              : undefined,
            txMatch,
          ),
        )
        .orderBy(desc(txScore), desc(transaction.date), desc(transaction.id))
        .limit(limit),
      tx
        .select({ id: payee.id, label: payee.name, sub: sql<string | null>`null`, score: pn.score })
        .from(payee)
        .where(and(eq(payee.householdId, hh), isNull(payee.deletedAt), pn.match))
        .orderBy(desc(pn.score), payee.name)
        .limit(limit),
      tx
        .select({ id: category.id, label: category.name, sub: category.type, score: cn.score })
        .from(category)
        .where(and(eq(category.householdId, hh), isNull(category.deletedAt), cn.match))
        .orderBy(desc(cn.score), category.name)
        .limit(limit),
      tx
        .select({ id: account.id, label: account.name, sub: account.institution, score: an.score })
        .from(account)
        .where(
          and(
            eq(account.householdId, hh),
            isNull(account.deletedAt),
            agent ? eq(account.agentVisible, true) : undefined,
            an.match,
          ),
        )
        .orderBy(desc(an.score), account.name)
        .limit(limit),
      tx
        .select({ id: contact.id, label: contact.name, sub: contact.email, score: kn.score })
        .from(contact)
        .where(and(eq(contact.householdId, hh), isNull(contact.deletedAt), kn.match))
        .orderBy(desc(kn.score), contact.name)
        .limit(limit),
      tx
        .select({ id: project.id, label: project.name, sub: sql<string | null>`null`, score: jn.score })
        .from(project)
        .where(and(eq(project.householdId, hh), isNull(project.deletedAt), jn.match))
        .orderBy(desc(jn.score), project.name)
        .limit(limit),
    ]);

    return {
      transactions: hits(txRows),
      payees: hits(payeeRows),
      categories: hits(catRows),
      accounts: hits(acctRows),
      contacts: hits(contactRows),
      projects: hits(projectRows),
    };
  },
});
