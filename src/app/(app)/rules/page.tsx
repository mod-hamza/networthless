import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { listAccounts } from "@/server/services/accounts";
import { listCategoryTree } from "@/server/services/categories";
import { getHousehold } from "@/server/services/household";
import { listProjects } from "@/server/services/projects";
import { listRules } from "@/server/services/rules";
import { listTags } from "@/server/services/tags";
import { flattenTree, type Option } from "./rule-model";
import { RulesList, type RuleNames } from "./rules-list";

export const metadata = { title: "Rules" };

export default async function RulesPage({
  searchParams,
}: {
  searchParams: Promise<{ payee?: string | string[]; category?: string | string[] }>;
}) {
  const sp = await searchParams;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const ctx = await getContext();
  const [household, rules, categories, tags, projects, accounts] = await Promise.all([
    getHousehold(ctx, {}),
    listRules(ctx, {}),
    listCategoryTree(ctx, {}),
    listTags(ctx, {}),
    listProjects(ctx, {}),
    listAccounts(ctx, {}),
  ]);

  const categoryOptions = flattenTree(categories);
  const tagOptions: Option[] = tags.map((t) => ({ id: t.id, label: t.name }));
  const projectOptions: Option[] = projects.map((p) => ({ id: p.id, label: p.name }));
  const accountOptions: Option[] = accounts.map((a) => ({ id: a.id, label: a.name }));
  const loanOptions: Option[] = accounts
    .filter((a) => a.type === "loan" || a.type === "mortgage")
    .map((a) => ({ id: a.id, label: a.name }));

  const payeeParam = first(sp.payee)?.trim() || undefined;
  const categoryParam = first(sp.category);
  const categoryId = categoryParam && categoryOptions.some((o) => o.id === categoryParam) ? categoryParam : undefined;
  const prefill = payeeParam || categoryId ? { payee: payeeParam, categoryId } : undefined;

  const names: RuleNames = {
    categories: Object.fromEntries(categoryOptions.map((o) => [o.id, o.label])),
    tags: Object.fromEntries(tagOptions.map((o) => [o.id, o.label])),
    projects: Object.fromEntries(projectOptions.map((o) => [o.id, o.label])),
    accounts: Object.fromEntries(accountOptions.map((o) => [o.id, o.label])),
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Rules" description="Automatic sorting for new transactions. Test them before they touch anything." />
      <RulesList
        rules={rules.map((r) => ({
          id: r.id,
          name: r.name,
          enabled: r.enabled,
          position: r.position,
          conditions: r.conditions,
          actions: r.actions,
        }))}
        options={{
          categories: categoryOptions,
          tags: tagOptions,
          projects: projectOptions,
          accounts: accountOptions,
          loanAccounts: loanOptions,
          decimals: household.baseCurrencyDecimals,
        }}
        names={names}
        prefill={prefill}
      />
    </div>
  );
}
