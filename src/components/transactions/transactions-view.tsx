"use client";

import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { setCategoryAction } from "@/app/(app)/transactions/actions";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { BulkBar } from "./bulk-bar";
import { DetailSheet } from "./detail-sheet";
import { FiltersBar, useListParams } from "./filters-bar";
import { NewTransactionDialog } from "./new-transaction-dialog";
import { SavedViewsMenu } from "./saved-views-menu";
import { StatusBadge, TxAmount, categoryLabel, payeeLabel } from "./shared";
import type { Lookups, SavedViewDTO, TxRow } from "./types";

const NONE = "__none__";

function CategoryCell({ row, lookups }: { row: TxRow; lookups: Lookups }) {
  const router = useRouter();
  const label = categoryLabel(row, lookups);
  if (row.type === "transfer" || row.splits.length !== 1) {
    return <span className="text-muted-foreground">{label}</span>;
  }
  const current = row.splits[0].categoryId;
  return (
    <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <Select
        value={current ?? NONE}
        onValueChange={async (v) => {
          const r = await setCategoryAction(row.id, v === NONE ? null : v);
          if ("error" in r) toast.error(r.error);
          else router.refresh();
        }}
      >
        <SelectTrigger className="h-7 w-44 border-transparent bg-transparent px-2 shadow-none hover:border-border" aria-label="Category">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>Uncategorized</SelectItem>
          {lookups.categories.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function TransactionsView({
  rows,
  total,
  page,
  pageSize,
  sortBy,
  sortDir,
  lookups,
  savedViews,
}: {
  rows: TxRow[];
  total: number;
  page: number;
  pageSize: number;
  sortBy: "date" | "amount";
  sortDir: "asc" | "desc";
  lookups: Lookups;
  savedViews: SavedViewDTO[];
}) {
  const { sp, update } = useListParams();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);

  const visibleIds = useMemo(() => new Set(rows.map((r) => r.id)), [rows]);
  const selectedIds = [...selected].filter((id) => visibleIds.has(id));
  const allSelected = rows.length > 0 && selectedIds.length === rows.length;
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)));

  const sortHeader = (key: "date" | "amount", label: string) => {
    const active = sortBy === key;
    const Icon = !active ? ArrowUpDownIcon : sortDir === "asc" ? ArrowUpIcon : ArrowDownIcon;
    return (
      <button
        type="button"
        className={cn("inline-flex items-center gap-1", key === "amount" && "ml-auto")}
        onClick={() => update({ sort: key, dir: active && sortDir === "desc" ? "asc" : "desc" })}
        aria-label={`Sort by ${label}`}
      >
        {label}
        <Icon className="size-3.5 opacity-60" />
      </button>
    );
  };

  const columns = useMemo<ColumnDef<TxRow>[]>(
    () => [
      {
        id: "select",
        header: () => <Checkbox checked={allSelected} onCheckedChange={toggleAll} aria-label="Select all" />,
        cell: ({ row }) => (
          <div onClick={(e) => e.stopPropagation()}>
            <Checkbox checked={selected.has(row.original.id)} onCheckedChange={() => toggle(row.original.id)} aria-label="Select row" />
          </div>
        ),
      },
      { id: "date", header: () => sortHeader("date", "Date"), cell: ({ row }) => <span className="tabular-nums">{row.original.date}</span> },
      { id: "payee", header: "Payee", cell: ({ row }) => <span className="block max-w-56 truncate font-medium">{payeeLabel(row.original)}</span> },
      { id: "category", header: "Category", cell: ({ row }) => <CategoryCell row={row.original} lookups={lookups} /> },
      { id: "account", header: "Account", cell: ({ row }) => <span className="text-muted-foreground">{row.original.accountName}</span> },
      {
        id: "amount",
        header: () => <div className="flex">{sortHeader("amount", "Amount")}</div>,
        cell: ({ row }) => <div className="text-right"><TxAmount row={row.original} lookups={lookups} /></div>,
      },
      { id: "status", header: "Status", cell: ({ row }) => <StatusBadge status={row.original.status} /> },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selected, allSelected, sortBy, sortDir, lookups, rows],
  );

  // Sorting and paging are server-side; the table only renders the page it was handed.
  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), manualSorting: true, manualPagination: true, getRowId: (r) => r.id });

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const goto = (p: number) => update({ page: p <= 1 ? null : String(p) });
  const filtered = ["from", "to", "accounts", "categories", "payees", "tags", "status", "min", "max", "q"].some((k) => sp.has(k));

  return (
    <div className="space-y-4">
      <PageHeader
        title="Transactions"
        description={`${total} ${total === 1 ? "transaction" : "transactions"}${filtered ? " match" : ""}.`}
        actions={
          <>
            <SavedViewsMenu views={savedViews} />
            <NewTransactionDialog lookups={lookups} />
          </>
        }
      />
      <FiltersBar lookups={lookups} />

      {rows.length === 0 ? (
        <EmptyState
          anim="empty-wallet"
          title={filtered ? "Nothing matches those filters." : "No transactions. Suspiciously frugal."}
          body={filtered ? "Loosen a filter or two." : "Add one with the New button, or let the wallet rest."}
        />
      ) : (
        <>
          <div className="hidden border-t-4 border-foreground bg-card md:block">
            <Table>
              <TableHeader>
                {table.getHeaderGroups().map((hg) => (
                  <TableRow key={hg.id}>
                    {hg.headers.map((h) => (
                      <TableHead key={h.id} className={cn(h.id === "select" && "w-10")}>
                        {flexRender(h.column.columnDef.header, h.getContext())}
                      </TableHead>
                    ))}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((r) => (
                  <TableRow
                    key={r.id}
                    data-state={selected.has(r.original.id) ? "selected" : undefined}
                    className="cursor-pointer"
                    tabIndex={0}
                    onClick={() => setOpenId(r.original.id)}
                    onKeyDown={(e) => e.key === "Enter" && setOpenId(r.original.id)}
                  >
                    {r.getVisibleCells().map((c) => (
                      <TableCell key={c.id}>{flexRender(c.column.columnDef.cell, c.getContext())}</TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <ul className="space-y-2 md:hidden">
            {rows.map((r) => (
              <li key={r.id}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setOpenId(r.id)}
                  onKeyDown={(e) => e.key === "Enter" && setOpenId(r.id)}
                  className="flex items-start gap-3 border-t-4 border-foreground bg-card p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div onClick={(e) => e.stopPropagation()} className="pt-0.5">
                    <Checkbox checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label="Select transaction" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-medium">{payeeLabel(r)}</span>
                      <TxAmount row={r} lookups={lookups} />
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="truncate">
                        {r.date} · {categoryLabel(r, lookups)} · {r.accountName}
                      </span>
                      <StatusBadge status={r.status} />
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>

          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              Page {page} of {pages} · {total} total
            </span>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => goto(page - 1)}>
                <ChevronLeftIcon /> Prev
              </Button>
              {Array.from({ length: pages }, (_, i) => i + 1)
                .filter((p) => p === 1 || p === pages || Math.abs(p - page) <= 1)
                .map((p, i, arr) => (
                  <span key={p} className="flex items-center gap-1">
                    {i > 0 && p - arr[i - 1] > 1 ? <span aria-hidden>…</span> : null}
                    <Button variant={p === page ? "default" : "outline"} size="sm" aria-current={p === page ? "page" : undefined} onClick={() => goto(p)}>
                      {p}
                    </Button>
                  </span>
                ))}
              <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => goto(page + 1)}>
                Next <ChevronRightIcon />
              </Button>
            </div>
          </div>
        </>
      )}

      <AnimatePresence>
        {selectedIds.length > 0 ? <BulkBar key="bulk" ids={selectedIds} lookups={lookups} onDone={() => setSelected(new Set())} /> : null}
      </AnimatePresence>
      <DetailSheet id={openId} lookups={lookups} onOpenChange={(o) => !o && setOpenId(null)} onOpenOther={(id) => setOpenId(id)} />
    </div>
  );
}
