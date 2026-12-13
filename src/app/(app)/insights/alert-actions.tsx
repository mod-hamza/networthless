"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { dismissAnomalyAction, markExpectedAction } from "./actions";

export function AlertActions({ id }: { id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (kind: "dismiss" | "expected") =>
    start(async () => {
      const r = kind === "dismiss" ? await dismissAnomalyAction(id) : await markExpectedAction(id);
      if ("error" in r) toast.error(r.error);
      else toast.success(kind === "dismiss" ? "Dismissed" : "Marked expected. Similar ones will stay quiet.");
      router.refresh();
    });
  return (
    <div className="flex shrink-0 gap-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => run("dismiss")}>
        Dismiss
      </Button>
      <Button size="sm" variant="secondary" disabled={pending} onClick={() => run("expected")}>
        Expected
      </Button>
    </div>
  );
}
