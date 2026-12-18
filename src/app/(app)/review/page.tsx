import { getLookups } from "@/app/(app)/transactions/lookups";
import { PageHeader } from "@/components/page-header";
import { ReviewList } from "@/components/transactions/review-list";
import { getContext } from "@/server/auth/session";
import { listReviewItems } from "@/server/services/receipts";

export const metadata = { title: "Review" };
export const dynamic = "force-dynamic";

export default async function ReviewPage() {
  const ctx = await getContext();
  const [lookups, { items, processing }] = await Promise.all([getLookups(ctx), listReviewItems(ctx, {})]);
  return (
    <div className="space-y-4">
      <PageHeader title="Review" description="Drafts waiting for a human. Confirm the right ones, discard the rest." />
      <ReviewList items={items} processing={processing} lookups={lookups} />
    </div>
  );
}
