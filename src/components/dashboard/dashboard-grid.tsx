"use client";

import { GripVerticalIcon, PencilIcon, PlusIcon, XIcon } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { Responsive, useContainerWidth, type LayoutItem as GridItem } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import { saveLayoutAction, type SaveLayoutResult } from "@/app/(app)/dashboard/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import type { LayoutItem, WidgetType } from "@/server/services/dashboard";
import { WIDGET_META } from "./meta";

const ALL_TYPES = Object.keys(WIDGET_META) as WidgetType[];
const COLS = 12;
const LG_MIN_WIDTH = 900;

/** Single-column order for small screens: read the grid top to bottom, left to right. */
function stacked(items: LayoutItem[]): GridItem[] {
  let y = 0;
  return [...items]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((it) => {
      const g = { i: it.i, x: 0, y, w: 1, h: it.h, minW: 1, minH: WIDGET_META[it.type].minH };
      y += it.h;
      return g;
    });
}

export function DashboardGrid({
  initialItems,
  layoutId,
  layoutName,
  layouts,
  nodes,
}: {
  initialItems: LayoutItem[];
  layoutId: string;
  layoutName: string;
  layouts: { id: string; name: string }[];
  nodes: Record<WidgetType, ReactNode>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const reduced = useReducedMotion();
  const { width, containerRef, mounted } = useContainerWidth();
  const [customizing, setCustomizing] = useState(false);
  const [items, setItems] = useState(initialItems);
  const [name, setName] = useState(layoutName);
  const [addType, setAddType] = useState<WidgetType | "">("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // Server sent a different layout (switched or saved): adopt it.
  const [seen, setSeen] = useState(initialItems);
  if (seen !== initialItems) {
    setSeen(initialItems);
    setItems(initialItems);
    setName(layoutName);
  }

  const isLg = width >= LG_MIN_WIDTH;
  const lg: GridItem[] = useMemo(
    () => items.map((it) => ({ i: it.i, x: it.x, y: it.y, w: it.w, h: it.h, minW: WIDGET_META[it.type].minW, minH: WIDGET_META[it.type].minH })),
    [items],
  );
  const layouts_ = useMemo(() => ({ lg, xs: stacked(items) }), [lg, items]);

  const finish = (r: SaveLayoutResult) => {
    if (!r.ok) return setError(r.error);
    setError(null);
    setCustomizing(false);
    const q = new URLSearchParams(params.toString());
    q.set("layout", r.layoutId);
    router.replace(`${pathname}?${q.toString()}`, { scroll: false });
    router.refresh();
  };

  const save = (asNew: boolean) =>
    start(async () => {
      finish(await saveLayoutAction({ layoutId: asNew ? undefined : layoutId, name: name.trim() || undefined, items }));
    });

  const add = () => {
    if (!addType) return;
    const m = WIDGET_META[addType];
    const bottom = items.reduce((b, it) => Math.max(b, it.y + it.h), 0);
    setItems([...items, { i: `${addType}-${Date.now().toString(36)}`, type: addType, x: 0, y: bottom, w: m.w, h: m.h }]);
    setAddType("");
  };

  const switchLayout = (id: string) => {
    const q = new URLSearchParams(params.toString());
    q.set("layout", id);
    router.replace(`${pathname}?${q.toString()}`, { scroll: false });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {layouts.length > 1 && !customizing ? (
            <Select value={layoutId} onValueChange={switchLayout}>
              <SelectTrigger className="w-44" aria-label="Layout">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {layouts.map((l) => (
                  <SelectItem key={l.id} value={l.id}>
                    {l.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {customizing ? (
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Layout name" className="w-44" />
          ) : null}
        </div>
        {customizing ? (
          <div className="flex flex-wrap items-center gap-2">
            <Select value={addType} onValueChange={(v) => setAddType(v as WidgetType)}>
              <SelectTrigger className="w-48" aria-label="Widget to add">
                <SelectValue placeholder="Add a widget" />
              </SelectTrigger>
              <SelectContent>
                {ALL_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {WIDGET_META[t].title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" onClick={add} disabled={!addType}>
              <PlusIcon /> Add
            </Button>
            <Button size="sm" onClick={() => save(false)} disabled={pending}>
              Save
            </Button>
            <Button variant="outline" size="sm" onClick={() => save(true)} disabled={pending}>
              Save as new
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setItems(initialItems);
                setName(layoutName);
                setError(null);
                setCustomizing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Button variant="outline" size="sm" onClick={() => setCustomizing(true)}>
            <PencilIcon /> Customize
          </Button>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {customizing && !isLg ? (
        <p className="text-xs text-muted-foreground">Drag and resize need a wider screen. You can still add and remove widgets here.</p>
      ) : null}

      <div ref={containerRef}>
        {mounted ? (
          <Responsive
            width={width}
            layouts={layouts_}
            breakpoints={{ lg: LG_MIN_WIDTH, xs: 0 }}
            cols={{ lg: COLS, xs: 1 }}
            rowHeight={56}
            margin={[16, 16]}
            containerPadding={[0, 0]}
            dragConfig={{ enabled: customizing && isLg, handle: ".nw-drag", cancel: ".nw-nodrag" }}
            resizeConfig={{ enabled: customizing && isLg }}
            onLayoutChange={(layout) => {
              if (!customizing || !isLg) return;
              setItems((prev) =>
                prev.map((it) => {
                  const g = layout.find((l) => l.i === it.i);
                  return g ? { ...it, x: g.x, y: g.y, w: g.w, h: g.h } : it;
                }),
              );
            }}
            style={reduced ? { transition: "none" } : undefined}
          >
            {items.map((it) => (
              <div key={it.i} className="relative">
                {nodes[it.type]}
                {customizing ? (
                  <div className="absolute inset-x-0 top-0 z-20 flex items-center justify-between rounded-t-xl border-b bg-background/90 px-2 py-1 backdrop-blur">
                    <span className="nw-drag flex cursor-grab items-center gap-1 text-xs text-muted-foreground active:cursor-grabbing">
                      <GripVerticalIcon className="size-4" /> {WIDGET_META[it.type].title}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="nw-nodrag size-6"
                      aria-label={`Remove ${WIDGET_META[it.type].title}`}
                      onClick={() => setItems((prev) => prev.filter((p) => p.i !== it.i))}
                    >
                      <XIcon />
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </Responsive>
        ) : null}
      </div>
      {items.length === 0 ? <p className="text-center text-sm text-muted-foreground">An empty dashboard. Bold minimalism. Add a widget if you want one.</p> : null}
    </div>
  );
}
