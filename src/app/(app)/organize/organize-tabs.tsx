"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CategoriesPanel } from "./categories-panel";
import { PayeesPanel } from "./payees-panel";
import { TagsPanel } from "./tags-panel";
import { flattenCategories, type CategoryNode, type PayeeNode, type TagNode } from "./types";

export function OrganizeTabs({
  categories,
  tags,
  payees,
}: {
  categories: CategoryNode[];
  tags: TagNode[];
  payees: PayeeNode[];
}) {
  return (
    <Tabs defaultValue="categories" className="space-y-4">
      <TabsList className="grid w-full grid-cols-3">
        <TabsTrigger value="categories">Categories</TabsTrigger>
        <TabsTrigger value="tags">Tags</TabsTrigger>
        <TabsTrigger value="payees">Payees</TabsTrigger>
      </TabsList>
      <TabsContent value="categories">
        <CategoriesPanel tree={categories} />
      </TabsContent>
      <TabsContent value="tags">
        <TagsPanel tags={tags} />
      </TabsContent>
      <TabsContent value="payees">
        <PayeesPanel payees={payees} categories={flattenCategories(categories)} />
      </TabsContent>
    </Tabs>
  );
}
