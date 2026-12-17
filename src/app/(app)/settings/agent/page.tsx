import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { getAgentSettings } from "@/server/services/agent-settings";
import { getSpend } from "@/server/services/providers";
import { AgentSettingsForm } from "./agent-settings-form";

export const metadata = { title: "Agent settings" };
export const dynamic = "force-dynamic";

export default async function AgentSettingsPage() {
  const ctx = await getContext();
  if (ctx.role !== "owner" && ctx.role !== "admin") {
    return (
      <div className="space-y-6">
        <PageHeader title="Agent" description="Owners and admins only." />
        <p className="text-sm text-muted-foreground">Ask an owner or admin to change these.</p>
      </div>
    );
  }
  const [settings, spend] = await Promise.all([getAgentSettings(ctx, {}), getSpend(ctx, {})]);
  const { actionTypes, defaults, ...policy } = settings;
  void defaults;
  return (
    <div className="space-y-6">
      <PageHeader title="Agent" description="What the agent may do, and how much of it you want to approve by hand." />
      <AgentSettingsForm initial={policy} actionTypes={[...actionTypes]} spend={{ usedCents: spend.usedCents, capCents: spend.capCents, percent: spend.percent }} />
    </div>
  );
}
