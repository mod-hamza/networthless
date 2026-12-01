import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getContext } from "@/server/auth/session";
import { CHANNEL_LABELS, EVENT_LABELS } from "@/server/notify/events";
import { listChannels, listDeliveries, listRoutes } from "@/server/services/notifications";
import { NotificationsForm } from "./notifications-form";

export const metadata = { title: "Notifications" };
export const dynamic = "force-dynamic";

const statusVariant = { sent: "default", pending: "secondary", failed: "destructive" } as const;

export default async function NotificationsPage() {
  const ctx = await getContext();
  const [channels, routes, deliveries] = await Promise.all([
    listChannels(ctx, {}),
    listRoutes(ctx, {}),
    listDeliveries(ctx, { limit: 50 }),
  ]);
  const quiet = routes.find((r) => r.quietHours)?.quietHours ?? null;
  const canManage = ctx.role === "owner" || ctx.role === "admin";

  return (
    <div className="space-y-6">
      <PageHeader
        title="Notifications"
        description="The in-app inbox is always on. Add channels if you want a nudge somewhere you will actually look."
      />
      <NotificationsForm
        canManage={canManage}
        telegramEnvToken={Boolean(process.env.TELEGRAM_BOT_TOKEN)}
        channels={channels.map((c) => ({ id: c.id, type: c.type, name: c.name, enabled: c.enabled }))}
        routes={routes.map((r) => ({ event: r.event, channelIds: r.channelIds }))}
        quietHours={quiet}
      />
      <Card>
        <CardHeader>
          <CardTitle>Delivery log</CardTitle>
          <CardDescription>Last 50 attempts. Failed sends retry up to 3 times, then stop and show here.</CardDescription>
        </CardHeader>
        <CardContent>
          {deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
          ) : (
            <ul className="divide-y text-sm">
              {deliveries.map((d) => (
                <li key={d.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{d.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {EVENT_LABELS[d.event]} to {d.channelName} ({CHANNEL_LABELS[d.channelType]}) · {d.attempts} attempt
                      {d.attempts === 1 ? "" : "s"} · {d.updatedAt.toLocaleString()}
                    </p>
                    {d.lastError ? <p className="text-xs text-destructive">{d.lastError}</p> : null}
                    {d.status === "pending" && d.nextAttemptAt ? (
                      <p className="text-xs text-muted-foreground">Next attempt {d.nextAttemptAt.toLocaleString()}</p>
                    ) : null}
                  </div>
                  <Badge variant={statusVariant[d.status]}>{d.status}</Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
