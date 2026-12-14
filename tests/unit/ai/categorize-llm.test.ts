import { afterEach, describe, expect, it, vi } from "vitest";
import { mockJsonModel } from "./mock";

vi.mock("@/server/ai/usage", () => ({
  assertUnderCap: vi.fn(async () => {}),
  recordUsage: vi.fn(async () => ({ costCents: 0 })),
}));

import { pickCategory } from "@/server/ai/categorize-llm";
import { setTestModel } from "@/server/ai/llm";

const cats = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Groceries" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Dining", parent: "Food" },
];
const facts = { payee: "X", amountRange: "under 10" };

afterEach(() => setTestModel(null));

describe("pickCategory", () => {
  it("returns an id that exists in the list", async () => {
    const model = mockJsonModel({ categoryId: cats[0].id, confidence: 0.9 });
    setTestModel(model);
    const r = await pickCategory({ householdId: "h", facts: { payee: "Spinneys", amountRange: "10 to 50" }, categories: cats });
    expect(r).toEqual({ categoryId: cats[0].id, confidence: 0.9 });
    const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(prompt).toContain("Spinneys");
    expect(prompt).toContain("Food > Dining");
  });
  it("rejects invented ids", async () => {
    setTestModel(mockJsonModel({ categoryId: "99999999-9999-4999-8999-999999999999", confidence: 0.99 }));
    expect(await pickCategory({ householdId: "h", facts, categories: cats })).toBeNull();
  });
  it("treats null and low confidence as no answer", async () => {
    setTestModel(mockJsonModel({ categoryId: null, confidence: 0.1 }));
    expect(await pickCategory({ householdId: "h", facts, categories: cats })).toBeNull();
    setTestModel(mockJsonModel({ categoryId: cats[1].id, confidence: 0.2 }));
    expect(await pickCategory({ householdId: "h", facts, categories: cats })).toBeNull();
  });
  it("skips the model when the household has no categories", async () => {
    const model = mockJsonModel({ categoryId: null, confidence: 1 });
    setTestModel(model);
    expect(await pickCategory({ householdId: "h", facts, categories: [] })).toBeNull();
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});
