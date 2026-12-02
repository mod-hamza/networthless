import { getLookups, toRows } from "@/app/(app)/transactions/lookups";
import { PageHeader } from "@/components/page-header";
import { ReviewList } from "@/components/transactions/review-list";
import { getContext } from "@/server/auth/session";
import { listTransactions } from "@/server/services/transactions";

export const metadata = { title: "Review" };

export default async function ReviewPage() {
  const ctx = await getContext();
  const [lookups, result] = await Promise.all([
    getLookups(ctx),
    listTransactions(ctx, { status: ["draft"], includeDrafts: true, limit: 200, sortBy: "date", sortDir: "desc" }),
  ]);
  return (
    <div className="space-y-4">
      <PageHeader title="Review" description="Drafts waiting for a human. Confirm the right ones, discard the rest." />
      <ReviewList rows={toRows(result.items)} lookups={lookups} />
    </div>
  );
}
