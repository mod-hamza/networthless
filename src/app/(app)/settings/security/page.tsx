import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { listTokens } from "@/server/services/api-tokens";
import { listSessions } from "@/server/services/auth";
import { getSecurityStatus } from "@/server/services/security";
import { SecurityForm } from "./security-form";

export const metadata = { title: "Security" };
export const dynamic = "force-dynamic";

export default async function SecurityPage() {
  const ctx = await getContext();
  const [status, sessions, tokens] = await Promise.all([
    getSecurityStatus(ctx, {}),
    listSessions(ctx, {}),
    listTokens(ctx, {}),
  ]);
  return (
    <div className="space-y-6">
      <PageHeader title="Security" description="Two-factor, sessions and API tokens. The boring part that matters." />
      <SecurityForm
        status={status}
        currentSessionId={ctx.sessionId}
        sessions={sessions.map((s) => ({
          id: s.id,
          ip: s.ip,
          userAgent: s.userAgent,
          lastUsedAt: s.lastUsedAt.toISOString(),
        }))}
        tokens={tokens.map((t) => ({
          id: t.id,
          name: t.name,
          scopes: t.scopes,
          ipAllowlist: t.ipAllowlist,
          expiresAt: t.expiresAt?.toISOString() ?? null,
          lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
          revokedAt: t.revokedAt?.toISOString() ?? null,
        }))}
      />
    </div>
  );
}
