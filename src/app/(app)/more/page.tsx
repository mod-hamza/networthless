"use client";

import Link from "next/link";
import { NAV_ITEMS } from "@/components/nav";
import { PageHeader } from "@/components/page-header";

export default function MorePage() {
  return (
    <div className="space-y-4">
      <PageHeader title="Everything else" description="The rest of the money-shaped rooms." />
      <ul className="grid grid-cols-2 gap-2">
        {NAV_ITEMS.filter((i) => !i.mobile).map(({ href, label, icon: Icon }) => (
          <li key={href}>
            <Link
              href={href}
              className="flex items-center gap-2 border-t-4 border-foreground bg-card p-3 font-semibold text-sm transition-colors hover:bg-secondary [&_svg]:size-4"
            >
              <Icon />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
