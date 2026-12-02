import { getLookups, toRows } from "@/app/(app)/transactions/lookups";
import { PageHeader } from "@/components/page-header";
import { TrashList } from "@/components/transactions/trash-list";
import { getContext } from "@/server/auth/session";
import { listTrash } from "@/server/services/transactions";

export const metadata = { title: "Trash" };

export default async function TrashPage() {
  const ctx = await getContext();
  const [lookups, result] = await Promise.all([getLookups(ctx), listTrash(ctx, { limit: 200 })]);
  return (
    <div className="space-y-4">
      <PageHeader title="Trash" description="Deleted transactions are kept for 30 days, then purged for good." />
      <TrashList rows={toRows(result.items)} lookups={lookups} />
    </div>
  );
}
