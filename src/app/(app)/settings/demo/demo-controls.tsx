"use client";

import { useState, useTransition } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { enterDemoAction, exitDemoAction, purgeDemoAction, type DemoState } from "./actions";

export function DemoControls({ inDemo, canStart }: { inDemo: boolean; canStart: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | undefined>();
  const go = (fn: () => Promise<DemoState>) =>
    start(async () => {
      const r = await fn();
      setError(r?.error);
    });

  return (
    <Card>
      <CardContent className="max-w-xl space-y-4">
        <p className="text-sm text-muted-foreground">
          Demo data lives in a separate household. It never mixes with your real accounts, reports or exports.
        </p>
        {inDemo ? <p className="text-sm font-medium text-primary">You are in the demo right now.</p> : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {inDemo ? (
            <Button type="button" onClick={() => go(exitDemoAction)} disabled={pending}>
              Back to my data
            </Button>
          ) : (
            <Button type="button" onClick={() => go(enterDemoAction)} disabled={pending || !canStart}>
              {pending ? "Preparing demo..." : "Enter demo"}
            </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="outline" disabled={pending || !canStart}>
                Delete demo data
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete the demo household?</AlertDialogTitle>
                <AlertDialogDescription>
                  This permanently removes all demo accounts, transactions and budgets. Your real data is not touched.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => go(purgeDemoAction)}>Delete demo data</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </CardContent>
    </Card>
  );
}
