import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { isDemoHousehold } from "@/server/services/demo";
import { DemoControls } from "./demo-controls";

export const metadata = { title: "Demo mode" };
export const dynamic = "force-dynamic";

export default async function DemoPage() {
  const ctx = await getContext();
  const inDemo = await isDemoHousehold(ctx);
  return (
    <div className="space-y-6">
      <PageHeader title="Demo mode" description="A sandbox with six months of fake, tidy data in three currencies." />
      <DemoControls inDemo={inDemo} canStart={ctx.role === "owner" || inDemo} />
    </div>
  );
}
