import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import type { ApprovalRowData } from "@/components/agent/types";
import { getContext } from "@/server/auth/session";
import { getAgentSettings } from "@/server/services/agent-settings";
import { listPending } from "@/server/services/approvals";
import { AgentTabs } from "./agent-tabs";

export const metadata = { title: "Agent" };
export const dynamic = "force-dynamic";

export default async function AgentPage() {
  const ctx = await getContext();
  const settings = await getAgentSettings(ctx, {});
  const pending = settings.masterEnabled ? await listPending(ctx) : [];
  return (
    <div className="space-y-6">
      <PageHeader
        title="Agent"
        description="Chat, approvals and a log of everything it did. Every change can be undone."
        actions={
          <Link href="/settings/agent" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
            Agent settings
          </Link>
        }
      />
      {settings.masterEnabled ? null : (
        <p className="rounded-md border p-3 text-sm text-muted-foreground">
          The agent is off. Chat is hidden, but the log below stays readable. <Link href="/settings/agent" className="underline underline-offset-4">Turn it on in settings</Link>.
        </p>
      )}
      <AgentTabs enabled={settings.masterEnabled} initialPending={JSON.parse(JSON.stringify(pending)) as ApprovalRowData[]} />
    </div>
  );
}
