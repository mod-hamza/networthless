import { PageHeader } from "@/components/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { todayInTz } from "@/lib/dates";
import { getContext } from "@/server/auth/session";
import { listAccounts } from "@/server/services/accounts";
import { listCategoryTree } from "@/server/services/categories";
import { listContacts } from "@/server/services/contacts";
import { getHousehold } from "@/server/services/household";
import { listOutstandingReimbursements } from "@/server/services/reimbursements";
import { listBalances } from "@/server/services/shared-expenses";
import { decimalsOf } from "../budgets/dto";
import { ContactsPanel } from "./contacts-panel";
import type { CategoryOption, ContactDTO } from "./dto";
import { ReimbursementsPanel } from "./reimbursements-panel";

export const metadata = { title: "Shared" };

export default async function SharedPage() {
  const ctx = await getContext();
  const [household, contacts, balances, accounts, tree, outstanding] = await Promise.all([
    getHousehold(ctx, {}),
    listContacts(ctx, {}),
    listBalances(ctx, {}),
    listAccounts(ctx, {}),
    listCategoryTree(ctx, { type: "expense" }),
    listOutstandingReimbursements(ctx, {}),
  ]);

  const dtos: ContactDTO[] = contacts.map((c) => ({
    id: c.id,
    name: c.name,
    email: c.email,
    balances: balances
      .filter((b) => b.contactId === c.id)
      .map((b) => ({ currency: b.currency, decimals: decimalsOf(b.currency), balance: b.balance.toString() })),
  }));
  const categories: CategoryOption[] = tree.flatMap((root) => [
    { id: root.id, name: root.name, depth: 0 },
    ...root.children.map((c) => ({ id: c.id, name: c.name, depth: 1 })),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader title="Shared" description="Who owes whom, one currency at a time." />
      <Tabs defaultValue="contacts">
        <TabsList>
          <TabsTrigger value="contacts">Contacts</TabsTrigger>
          <TabsTrigger value="reimbursements">Reimbursements</TabsTrigger>
        </TabsList>
        <TabsContent value="contacts" className="pt-4">
          <ContactsPanel
            contacts={dtos}
            accounts={accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency }))}
            categories={categories}
            today={todayInTz(household.timezone)}
            baseCurrency={household.baseCurrency}
          />
        </TabsContent>
        <TabsContent value="reimbursements" className="pt-4">
          <ReimbursementsPanel
            items={outstanding.map((o) => ({
              id: o.id,
              date: o.date,
              description: o.description,
              currency: o.currency,
              decimals: decimalsOf(o.currency),
              expected: o.expected.toString(),
            }))}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
