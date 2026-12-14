import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { getSpend, listProviders } from "@/server/services/providers";
import { ProvidersForm } from "./providers-form";

export const metadata = { title: "Providers" };
export const dynamic = "force-dynamic";

export default async function ProvidersPage() {
  const ctx = await getContext();
  if (ctx.role !== "owner" && ctx.role !== "admin") {
    return (
      <div className="space-y-6">
        <PageHeader title="Providers" description="Bring your own AI. Owners and admins only." />
        <p className="text-sm text-muted-foreground">Ask an owner or admin to set these up.</p>
      </div>
    );
  }
  const [providers, spend] = await Promise.all([listProviders(ctx, {}), getSpend(ctx, {})]);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Providers"
        description="Bring your own key. Nothing is on by default, and the agent stays off until you configure one."
      />
      <ProvidersForm
        providers={providers}
        spend={{
          month: spend.month,
          usedCents: spend.usedCents,
          capCents: spend.capCents,
          percent: spend.percent,
          warn: spend.warn,
          inputTokens: spend.inputTokens,
          outputTokens: spend.outputTokens,
        }}
      />
    </div>
  );
}
