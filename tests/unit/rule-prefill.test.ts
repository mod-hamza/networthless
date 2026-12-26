import { describe, expect, it } from "vitest";
import { prefilledForm } from "@/app/(app)/rules/rule-model";

describe("prefilledForm", () => {
  it("seeds payee contains X -> set category Y", () => {
    const f = prefilledForm({ payee: " Netflix ", categoryId: "cat-1" });
    expect(f.name).toBe("Netflix");
    expect(f.conditions).toHaveLength(1);
    expect(f.conditions[0]).toMatchObject({ field: "payee", op: "contains", value: "Netflix" });
    expect(f.actions[0]).toMatchObject({ type: "set_category", category: "cat-1" });
  });

  it("leaves untouched parts empty", () => {
    const f = prefilledForm({ categoryId: "cat-1" });
    expect(f.conditions[0].value).toBe("");
    expect(f.name).toBe("");
  });
});
