import { DatabaseIcon, FlaskConicalIcon, HomeIcon, PaletteIcon, ShieldIcon, Trash2Icon, type LucideIcon, BellIcon, BotIcon, SendIcon, SparklesIcon } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";

export const metadata = { title: "Settings" };

const CARDS: { href: string; title: string; body: string; icon: LucideIcon }[] = [
  { href: "/settings/household", title: "Household", body: "Name, base currency, time zone, first day of week.", icon: HomeIcon },
  { href: "/settings/appearance", title: "Appearance", body: "Theme and privacy defaults.", icon: PaletteIcon },
  { href: "/settings/security", title: "Security", body: "Two-factor, sessions and API tokens.", icon: ShieldIcon },
  { href: "/settings/providers", title: "AI providers", body: "Bring your own key. Pick models and what data may leave.", icon: SparklesIcon },
  { href: "/settings/agent", title: "Agent", body: "Master switch, permissions and the big red button.", icon: BotIcon },
  { href: "/settings/telegram", title: "Telegram", body: "Link a chat to talk to your money from your phone.", icon: SendIcon },
  { href: "/settings/notifications", title: "Notifications", body: "Telegram, Discord, ntfy, webhooks and quiet hours.", icon: BellIcon },
  { href: "/settings/data", title: "Data", body: "Export your data and check backups.", icon: DatabaseIcon },
  { href: "/settings/demo", title: "Demo mode", body: "Explore with fake data. Your real data stays put.", icon: FlaskConicalIcon },
  { href: "/trash", title: "Trash", body: "Restore things you deleted in a hurry.", icon: Trash2Icon },
];

export default function SettingsPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Settings" description="Where the knobs live." />
      <ul className="grid gap-3 sm:grid-cols-2">
        {CARDS.map(({ href, title, body, icon: Icon }) => (
          <li key={href}>
            <Link href={href} className="block rounded-xl transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring">
              <Card className="h-full">
                <CardContent className="flex items-start gap-3">
                  <Icon className="mt-0.5 size-5 text-primary" />
                  <div>
                    <div className="font-medium">{title}</div>
                    <p className="text-sm text-muted-foreground">{body}</p>
                  </div>
                </CardContent>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
