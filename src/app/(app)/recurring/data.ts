import { todayInTz } from "@/lib/dates";
import type { SessionContext } from "@/server/auth/session";
import { listAccounts } from "@/server/services/accounts";
import { listBills } from "@/server/services/bills";
import { listCategoryTree } from "@/server/services/categories";
import { listInstallmentPlans } from "@/server/services/installments";
import { getHousehold } from "@/server/services/household";
import { listPayees } from "@/server/services/payees";
import { listTemplates, listUpcoming } from "@/server/services/recurring";
import { detectSubscriptions, getSubscriptionPrices, listSubscriptions } from "@/server/services/subscriptions";
import type {
  BillDTO,
  OccurrenceDTO,
  Opt,
  PlanDTO,
  RecurringData,
  SubscriptionDTO,
  SuggestionDTO,
  TemplateDTO,
} from "./types";

/** Bigint and Date safe copy for the client boundary (bigint becomes a string). */
function plain<T>(v: unknown): T {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x))) as T;
}

type CatNode = { id: string; name: string; children: CatNode[] };

function flattenCats(nodes: CatNode[], prefix = ""): Opt[] {
  return nodes.flatMap((n) => [{ id: n.id, label: prefix + n.name }, ...flattenCats(n.children, `${prefix}${n.name} / `)]);
}

/** Everything the /recurring page shows, loaded in one pass. */
export async function loadRecurringData(ctx: SessionContext): Promise<RecurringData> {
  const hh = await getHousehold(ctx, {});
  const today = todayInTz(hh.timezone);
  const [upcoming, templates, bills, subs, detected, plans, accounts, tree, payees] = await Promise.all([
    listUpcoming(ctx, { days: 30 }),
    listTemplates(ctx, { includeInactive: true }),
    listBills(ctx, { includePaid: true }),
    listSubscriptions(ctx, {}),
    detectSubscriptions(ctx, {}),
    listInstallmentPlans(ctx, {}),
    listAccounts(ctx, {}),
    listCategoryTree(ctx, {}),
    listPayees(ctx, {}),
  ]);
  const prices = await Promise.all(subs.items.map((s) => getSubscriptionPrices(ctx, { id: s.id })));

  return {
    today,
    baseCurrency: hh.baseCurrency,
    upcoming: plain<OccurrenceDTO[]>(upcoming),
    templates: plain<TemplateDTO[]>(templates),
    bills: plain<BillDTO[]>(bills),
    subscriptions: plain<SubscriptionDTO[]>(subs.items.map((s, i) => ({ ...s, prices: prices[i] }))),
    totals: plain<RecurringData["totals"]>(subs.totals),
    suggestions: plain<SuggestionDTO[]>(detected),
    plans: plain<PlanDTO[]>(plans),
    accounts: accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency })),
    categories: flattenCats(tree as unknown as CatNode[]),
    payees: payees.map((p) => ({ id: p.id, label: p.name })),
  };
}
