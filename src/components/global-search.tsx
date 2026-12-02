"use client";

import { SearchIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { searchAction } from "@/app/(app)/transactions/actions";
import { registerCommand } from "@/components/command-registry";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type Hit = { id: string; label: string; sub: string | null };
type Results = {
  transactions: Hit[];
  payees: Hit[];
  categories: Hit[];
  accounts: Hit[];
  contacts: Hit[];
  projects: Hit[];
};

const GROUPS: { key: keyof Results; title: string; href: (h: Hit) => string }[] = [
  { key: "transactions", title: "Transactions", href: (h) => `/transactions?q=${encodeURIComponent(h.label)}` },
  { key: "payees", title: "Payees", href: (h) => `/transactions?payees=${h.id}` },
  { key: "categories", title: "Categories", href: (h) => `/transactions?categories=${h.id}` },
  { key: "accounts", title: "Accounts", href: (h) => `/accounts/${h.id}` },
  { key: "contacts", title: "Contacts", href: () => "/more" },
  { key: "projects", title: "Projects", href: () => "/more" },
];

/** Header search popover. The orchestrator mounts it; it also registers a palette command. */
export function GlobalSearch() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  useEffect(
    () =>
      registerCommand({
        id: "search",
        label: "Search everything",
        group: "Actions",
        keywords: ["find", "transactions", "payees"],
        icon: SearchIcon,
        run: () => setOpen(true),
      }),
    [],
  );

  useEffect(() => {
    const term = q.trim();
    const mine = ++seq.current;
    if (!term) {
      setResults(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const t = setTimeout(() => {
      void searchAction(term).then((r) => {
        if (mine !== seq.current) return;
        setResults(r as Results | null);
        setLoading(false);
      });
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const go = (href: string) => {
    setOpen(false);
    setQ("");
    router.push(href);
  };

  const any = results && GROUPS.some((g) => results[g.key].length > 0);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Search">
          <SearchIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))] p-0">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search transactions, payees, accounts" value={q} onValueChange={setQ} />
          <CommandList>
            {!q.trim() ? <p className="py-6 text-center text-sm text-muted-foreground">Type to search.</p> : null}
            {q.trim() && !loading && !any ? <CommandEmpty>Nothing found. It may have been spent.</CommandEmpty> : null}
            {loading ? <p className="py-6 text-center text-sm text-muted-foreground">Searching...</p> : null}
            {results && !loading
              ? GROUPS.filter((g) => results[g.key].length > 0).map((g) => (
                  <CommandGroup key={g.key} heading={g.title}>
                    {results[g.key].map((h) => (
                      <CommandItem key={`${g.key}${h.id}`} value={`${g.key}-${h.id}`} onSelect={() => go(g.href(h))}>
                        <span className="truncate">{h.label}</span>
                        {h.sub ? <span className="ml-auto text-xs text-muted-foreground">{h.sub}</span> : null}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))
              : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
