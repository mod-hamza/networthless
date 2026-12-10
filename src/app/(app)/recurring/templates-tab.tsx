"use client";

import { useState } from "react";
import { toast } from "sonner";
import { isoDecimals } from "@/app/(app)/accounts/shared";
import { EmptyState } from "@/components/empty-state";
import { Money } from "@/components/money";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { scheduleText } from "./format";
import { deleteTemplateAction, setTemplateActiveAction } from "./actions";
import { TemplateDialog } from "./template-dialog";
import type { RecurringData, TemplateDTO } from "./types";

type DialogState = { template: TemplateDTO | null } | null;

export function TemplatesTab({ data }: { data: RecurringData }) {
  const [dialog, setDialog] = useState<DialogState>(null);
  const [deleting, setDeleting] = useState<TemplateDTO | null>(null);

  const newButton = (
    <Button onClick={() => setDialog({ template: null })} disabled={data.accounts.length === 0}>
      New template
    </Button>
  );

  return (
    <div className="space-y-4">
      <div className="flex justify-end">{newButton}</div>

      {data.accounts.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState anim="empty-wallet" title="No account, no template." body="Add an account first. Money needs somewhere to live." />
          </CardContent>
        </Card>
      ) : data.templates.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              anim="coin-drop"
              title="No templates yet. Rent is probably waiting."
              body="Templates make the same payment or paycheck appear on schedule."
              action={newButton}
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {data.templates.map((t) => (
            <Card key={t.id} className={t.active ? undefined : "opacity-60"}>
              <CardContent className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="truncate font-medium">{t.name}</p>
                    <p className="text-xs text-muted-foreground">{scheduleText(t.rule)}</p>
                  </div>
                  <Money minor={t.amount} currency={t.currency} decimals={isoDecimals(t.currency)} signed className="shrink-0 font-medium" />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary" className="capitalize">{t.type}</Badge>
                  <Badge variant="outline">{t.postingMode === "auto_post" ? "Auto post" : "Confirm first"}</Badge>
                  {t.amountModel === "variable" ? <Badge variant="outline">Estimate</Badge> : null}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Switch
                      checked={t.active}
                      onCheckedChange={async (v) => {
                        const r = await setTemplateActiveAction(t.id, v);
                        if ("error" in r) toast.error(r.error);
                      }}
                      aria-label={`Active: ${t.name}`}
                    />
                    Active
                  </label>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setDialog({ template: t })}>
                      Edit
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setDeleting(t)}>
                      Delete
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {dialog ? (
        <TemplateDialog
          key={dialog.template?.id ?? "new"}
          template={dialog.template}
          today={data.today}
          accounts={data.accounts}
          categories={data.categories}
          payees={data.payees}
          onClose={() => setDialog(null)}
        />
      ) : null}

      <DeleteTemplateDialog template={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

function DeleteTemplateDialog({ template, onClose }: { template: TemplateDTO | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog open={template !== null} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {template?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Upcoming occurrences are skipped. Posted transactions stay where they are.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            onClick={async (e) => {
              e.preventDefault();
              if (!template) return;
              setBusy(true);
              const r = await deleteTemplateAction(template.id);
              setBusy(false);
              if ("error" in r) {
                toast.error(r.error);
                return;
              }
              toast.success("Template deleted.");
              onClose();
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
