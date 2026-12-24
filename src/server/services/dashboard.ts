import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { dashboardLayout } from "@/db/schema/reporting";
import { NotFoundError } from "../errors";
import { defineService } from "../service";

export const WIDGET_TYPES = [
  "net-worth",
  "account-balances",
  "spending-donut",
  "income-expenses",
  "budget-bars",
  "recent-transactions",
  "review-queue",
  "upcoming-bills",
  "saved-reports",
] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

export type LayoutItem = {
  /** Unique instance id within the layout. */
  i: string;
  type: WidgetType;
  x: number;
  y: number;
  w: number;
  h: number;
  settings?: Record<string, unknown>;
};
export type NamedLayout = { id: string; name: string; items: LayoutItem[] };
type Stored = { version: 1; activeId: string; layouts: NamedLayout[] };

/** 12-column grid. Used when the user has never saved a layout. */
export const DEFAULT_LAYOUT_ITEMS: readonly LayoutItem[] = [
  { i: "net-worth", type: "net-worth", x: 0, y: 0, w: 4, h: 3 },
  { i: "account-balances", type: "account-balances", x: 4, y: 0, w: 8, h: 3 },
  { i: "spending-donut", type: "spending-donut", x: 0, y: 3, w: 6, h: 6 },
  { i: "income-expenses", type: "income-expenses", x: 6, y: 3, w: 6, h: 6 },
  { i: "budget-bars", type: "budget-bars", x: 0, y: 9, w: 6, h: 6 },
  { i: "recent-transactions", type: "recent-transactions", x: 6, y: 9, w: 6, h: 6 },
  { i: "review-queue", type: "review-queue", x: 0, y: 15, w: 4, h: 3 },
  { i: "upcoming-bills", type: "upcoming-bills", x: 4, y: 15, w: 8, h: 3 },
];

export const DEFAULT_LAYOUT_ID = "default";

const itemSchema = z.object({
  i: z.string().trim().min(1).max(64),
  type: z.enum(WIDGET_TYPES),
  x: z.number().int().min(0).max(100),
  y: z.number().int().min(0).max(10000),
  w: z.number().int().min(1).max(12),
  h: z.number().int().min(1).max(40),
  settings: z.record(z.string(), z.unknown()).optional(),
});

const defaultNamed = (): NamedLayout => ({
  id: DEFAULT_LAYOUT_ID,
  name: "Default",
  items: DEFAULT_LAYOUT_ITEMS.map((x) => ({ ...x })),
});

function parse(raw: unknown): Stored {
  const r = raw as Partial<Stored> | null;
  if (r && typeof r === "object" && !Array.isArray(r) && Array.isArray(r.layouts) && r.layouts.length) {
    const layouts = r.layouts.filter((l) => l && typeof l.id === "string" && Array.isArray(l.items));
    if (layouts.length) {
      const activeId = layouts.some((l) => l.id === r.activeId) ? (r.activeId as string) : layouts[0]!.id;
      return { version: 1, activeId, layouts };
    }
  }
  const d = defaultNamed();
  return { version: 1, activeId: d.id, layouts: [d] };
}

export const getLayout = defineService({
  name: "dashboard.getLayout",
  action: "dashboard.read",
  write: false,
  input: z.object({ layoutId: z.string().trim().min(1).max(64).optional() }),
  async handler(ctx, input, tx) {
    const [row] = await tx
      .select()
      .from(dashboardLayout)
      .where(and(eq(dashboardLayout.householdId, ctx.householdId), eq(dashboardLayout.userId, ctx.userId)));
    const stored = parse(row?.layout);
    const wantedId = input.layoutId ?? stored.activeId;
    const active = stored.layouts.find((l) => l.id === wantedId);
    if (!active) throw new NotFoundError("Layout not found");
    return {
      isDefault: !row,
      activeId: active.id,
      layouts: stored.layouts.map((l) => ({ id: l.id, name: l.name })),
      name: active.name,
      items: active.items,
    };
  },
});

export const saveLayout = defineService({
  name: "dashboard.saveLayout",
  action: "dashboard.update",
  write: true,
  input: z.object({
    /** Existing id to overwrite; omit to create a new named layout. */
    layoutId: z.string().trim().min(1).max(64).optional(),
    name: z.string().trim().min(1).max(60).optional(),
    items: z.array(itemSchema).max(60),
    makeActive: z.boolean().default(true),
  }),
  async handler(ctx, input, tx, { record }) {
    const [row] = await tx
      .select()
      .from(dashboardLayout)
      .where(and(eq(dashboardLayout.householdId, ctx.householdId), eq(dashboardLayout.userId, ctx.userId)));
    const stored = parse(row?.layout);
    const before = row ? row.layout : null;

    const items = input.items.filter((i, idx) => input.items.findIndex((o) => o.i === i.i) === idx);

    let id = input.layoutId;
    const existing = id ? stored.layouts.find((l) => l.id === id) : undefined;
    if (id && !existing) throw new NotFoundError("Layout not found");
    if (existing) {
      existing.items = items;
      if (input.name) existing.name = input.name;
    } else {
      id = crypto.randomUUID();
      stored.layouts.push({ id, name: input.name ?? `Layout ${stored.layouts.length + 1}`, items });
    }
    if (input.makeActive) stored.activeId = id!;

    let rowId: string;
    if (row) {
      await tx
        .update(dashboardLayout)
        .set({ layout: stored, updatedAt: new Date() })
        .where(
          and(eq(dashboardLayout.id, row.id), eq(dashboardLayout.householdId, ctx.householdId), eq(dashboardLayout.userId, ctx.userId)),
        );
      rowId = row.id;
    } else {
      const [ins] = await tx
        .insert(dashboardLayout)
        .values({ householdId: ctx.householdId, userId: ctx.userId, layout: stored })
        .returning({ id: dashboardLayout.id });
      rowId = ins!.id;
    }
    await record("dashboard_layout", rowId, row ? "update" : "create", before, stored);
    return { layoutId: id!, layouts: stored.layouts.map((l) => ({ id: l.id, name: l.name })) };
  },
});
