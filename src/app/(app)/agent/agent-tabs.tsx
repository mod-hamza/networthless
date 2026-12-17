"use client";

import { ChatPanel } from "@/components/agent/chat-panel";
import type { ApprovalRowData } from "@/components/agent/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ActivityTab } from "./activity-tab";
import { ApprovalsTab } from "./approvals-tab";

export function AgentTabs({ enabled, initialPending }: { enabled: boolean; initialPending: ApprovalRowData[] }) {
  return (
    <Tabs defaultValue={enabled ? "chat" : "activity"}>
      <TabsList>
        <TabsTrigger value="chat" disabled={!enabled}>
          Chat
        </TabsTrigger>
        <TabsTrigger value="approvals">Approvals{initialPending.length > 0 ? ` (${initialPending.length})` : ""}</TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
      </TabsList>
      <TabsContent value="chat">
        <div className="flex h-[calc(100dvh-16rem)] min-h-96 flex-col rounded-lg border">
          <ChatPanel />
        </div>
      </TabsContent>
      <TabsContent value="approvals">
        <ApprovalsTab initial={initialPending} />
      </TabsContent>
      <TabsContent value="activity">
        <ActivityTab />
      </TabsContent>
    </Tabs>
  );
}
