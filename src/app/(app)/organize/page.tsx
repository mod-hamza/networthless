import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { listCategoryTree } from "@/server/services/categories";
import { listPayees } from "@/server/services/payees";
import { listTags } from "@/server/services/tags";
import { OrganizeTabs } from "./organize-tabs";

export const metadata = { title: "Organize" };

export default async function OrganizePage() {
  const ctx = await getContext();
  const [categories, tags, payees] = await Promise.all([
    listCategoryTree(ctx, {}),
    listTags(ctx, {}),
    listPayees(ctx, {}),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Organize"
        description="Categories, tags and payees. The drawers, tidied."
      />
      <OrganizeTabs categories={categories} tags={tags} payees={payees} />
    </div>
  );
}
