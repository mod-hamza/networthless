import type { ReactNode } from "react";
import { Anim, type AnimName } from "@/components/anim/lottie";
import { cn } from "@/lib/utils";

export function EmptyState({
  anim,
  title,
  body,
  action,
  className,
  loop = false,
}: {
  anim: AnimName;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  className?: string;
  loop?: boolean;
}) {
  return (
    <div className={cn("flex flex-col items-center gap-3 px-4 py-10 text-center", className)}>
      <Anim name={anim} size={112} loop={loop} staticFrame={60} />
      <h2 className="text-lg font-extrabold tracking-tight">{title}</h2>
      {body ? <p className="max-w-sm text-sm text-muted-foreground">{body}</p> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
