import { PageHeader } from "@/components/page-header";
import { getContext } from "@/server/auth/session";
import { listLinks } from "@/server/services/telegram-link";
import { getBotUsername } from "@/server/telegram";
import { TelegramForm } from "./telegram-form";

export const metadata = { title: "Telegram" };
export const dynamic = "force-dynamic";

export default async function TelegramPage() {
  const ctx = await getContext();
  const configured = Boolean(process.env.TELEGRAM_BOT_TOKEN) && process.env.TELEGRAM_ENABLED !== "false";
  const [links, botUsername] = await Promise.all([listLinks(ctx, {}), configured ? getBotUsername() : Promise.resolve(null)]);
  return (
    <div className="space-y-6">
      <PageHeader title="Telegram" description="Ask questions, add expenses and approve changes from a chat. Private chats only." />
      <TelegramForm
        configured={configured}
        botUsername={botUsername}
        links={links.map((l) => ({ id: l.id, username: l.username, chatSuffix: l.chatSuffix, linkedAt: l.linkedAt ? l.linkedAt.toISOString() : null }))}
      />
    </div>
  );
}
