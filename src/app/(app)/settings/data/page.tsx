import { DownloadIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { getContext } from "@/server/auth/session";
import { lastBackupStatus } from "@/server/services/backups";

export const metadata = { title: "Data" };
export const dynamic = "force-dynamic";

function size(bytes: number | null | undefined) {
  if (!bytes) return "unknown size";
  const u = ["B", "KB", "MB", "GB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}

const when = (d: Date | null | undefined) => (d ? d.toISOString().replace("T", " ").slice(0, 16) + " UTC" : "never");

export default async function DataPage() {
  const ctx = await getContext();
  const b = await lastBackupStatus(ctx, {});
  const variant = b.status === "succeeded" ? "default" : b.status === "failed" ? "destructive" : "secondary";
  return (
    <div className="space-y-6">
      <PageHeader title="Data" description="Your data stays yours. Take it with you any time." />
      <Card>
        <CardContent className="space-y-3">
          <h2 className="font-medium">Export</h2>
          <div className="flex flex-wrap gap-2 text-sm">
            <a className="inline-flex items-center gap-2 rounded-md border px-3 py-2 hover:bg-secondary [&_svg]:size-4" href="/api/export/transactions" download>
              <DownloadIcon /> Transactions (CSV)
            </a>
            <a className="inline-flex items-center gap-2 rounded-md border px-3 py-2 hover:bg-secondary [&_svg]:size-4" href="/api/export/full" download>
              <DownloadIcon /> Everything (JSON)
            </a>
          </div>
          <p className="text-xs text-muted-foreground">Demo data is never included.</p>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="space-y-2">
          <div className="flex items-center gap-2">
            <h2 className="font-medium">Backups</h2>
            <Badge variant={variant}>{b.status === "none" ? "no backups yet" : b.status}</Badge>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Last run</dt>
            <dd>{when(b.lastRun?.startedAt)}</dd>
            <dt className="text-muted-foreground">Last success</dt>
            <dd>
              {when(b.lastSucceeded?.finishedAt)} ({size(b.lastSucceeded?.sizeBytes)})
            </dd>
            {b.lastRun?.error ? (
              <>
                <dt className="text-muted-foreground">Error</dt>
                <dd className="text-destructive">{b.lastRun.error}</dd>
              </>
            ) : null}
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
