import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { buttonVariants } from "@/components/ui/button";
import { AppError } from "@/server/errors";
import { getContext } from "@/server/auth/session";
import { getAccount, getAccountBalances } from "@/server/services/accounts";
import { getHousehold } from "@/server/services/household";
import { fromMinor } from "@/lib/money";
import { AccountControls } from "../account-controls";
import { AccountDialog } from "../account-dialog";
import { Amounts, type Base, UtilizationBar } from "../account-parts";
import { EMPTY_FORM, type AccountFormValues, TYPE_LABELS, isoDecimals, utilization } from "../shared";

export const metadata = { title: "Account" };

export default async function AccountDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getContext();
  const account = await getAccount(ctx, { id }).catch((e: unknown) => {
    if (e instanceof AppError) notFound();
    throw e;
  });
  const [household, balances] = await Promise.all([
    getHousehold(ctx, {}),
    getAccountBalances(ctx, { includeArchived: true }),
  ]);
  const bal = balances.accounts.find((b) => b.id === id);
  if (!bal) notFound();

  const base: Base = { code: household.baseCurrency, decimals: household.baseCurrencyDecimals };
  const decimals = isoDecimals(account.currency);
  const pct = utilization(bal.availableMinor, account.creditLimit);

  const initial: AccountFormValues = {
    ...EMPTY_FORM,
    name: account.name,
    type: account.type,
    currency: account.currency,
    openingBalance: fromMinor(account.openingBalance, decimals),
    openingBalanceDate: account.openingBalanceDate ?? "",
    institution: account.institution ?? "",
    color: account.color ?? EMPTY_FORM.color,
    includeInNetWorth: account.includeInNetWorth,
    agentVisible: account.agentVisible,
    apr: account.apr ?? "",
    loanTermMonths: account.loanTermMonths?.toString() ?? "",
    loanPaymentAmount: account.loanPaymentAmount === null ? "" : fromMinor(account.loanPaymentAmount, decimals),
    loanStartDate: account.loanStartDate ?? "",
    statementDay: account.statementDay?.toString() ?? "",
    dueDay: account.dueDay?.toString() ?? "",
    creditLimit: account.creditLimit === null ? "" : fromMinor(account.creditLimit, decimals),
  };

  const facts: [string, string][] = [
    ["Opening balance", `${initial.openingBalance || "0"} ${account.currency}`],
    ["Opening date", account.openingBalanceDate ?? "Not set"],
    ["Included in net worth", account.includeInNetWorth ? "Yes" : "No"],
    ["Visible to the assistant", account.agentVisible ? "Yes" : "No"],
  ];
  if (account.apr !== null) facts.push(["APR", `${account.apr}%`]);
  if (account.loanTermMonths !== null) facts.push(["Term", `${account.loanTermMonths} months`]);
  if (account.loanPaymentAmount !== null) facts.push(["Payment", `${initial.loanPaymentAmount} ${account.currency}`]);
  if (account.loanStartDate) facts.push(["Loan start", account.loanStartDate]);
  if (account.statementDay !== null) facts.push(["Statement day", String(account.statementDay)]);
  if (account.dueDay !== null) facts.push(["Due day", String(account.dueDay)]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={account.name}
        description={`${account.institution ?? "No institution"} · ${TYPE_LABELS[account.type]}${account.archived ? " · archived" : ""}`}
        actions={<AccountDialog accountId={id} initial={initial} />}
      />

      <Card>
        <CardHeader>
          <CardDescription>Balance</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Amounts
              label="Cleared"
              minor={bal.clearedMinor}
              currency={account.currency}
              decimals={decimals}
              baseMinor={bal.baseClearedMinor}
              base={base}
            />
            <Amounts
              label="Available"
              minor={bal.availableMinor}
              currency={account.currency}
              decimals={decimals}
              baseMinor={bal.baseAvailableMinor}
              base={base}
            />
          </div>
          {bal.unvaluedHoldings > 0 ? (
            <p className="text-sm text-muted-foreground">
              {bal.unvaluedHoldings} holding(s) have no price yet and are left out of this total.
            </p>
          ) : null}
          {pct !== null && account.creditLimit !== null ? (
            <UtilizationBar pct={pct} limit={account.creditLimit.toString()} currency={account.currency} decimals={decimals} />
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            {facts.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3 border-b pb-2 sm:border-0 sm:pb-0">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="text-right font-medium">{v}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Transactions</CardTitle>
          <CardDescription>The full list lives on the transactions page, filtered to this account.</CardDescription>
        </CardHeader>
        <CardContent>
          <Link href={`/transactions?accountIds=${id}`} className={buttonVariants({ variant: "outline" })}>
            Open transactions
          </Link>
        </CardContent>
      </Card>

      <AccountControls id={id} name={account.name} archived={account.archived} />
    </div>
  );
}
