import { describe, expect, it } from "vitest";
import { DEFAULT_MATRIX, isDestructiveAction, matrixKey, resolveMatrix, scopeAllows } from "@/server/agent/matrix";

describe("matrixKey", () => {
  it("maps reads to read", () => {
    for (const a of ["transaction.read", "account.read", "category.read", "report.read", "search.read", "budget.read", "goal.read"]) {
      expect(matrixKey(a)).toBe("read");
    }
  });
  it("maps writes to matrix keys", () => {
    expect(matrixKey("transaction.create")).toBe("transaction.create");
    expect(matrixKey("transaction.restore")).toBe("transaction.update");
    expect(matrixKey("transaction.bulk")).toBe("transaction.bulk");
    expect(matrixKey("category.create")).toBe("category.write");
    expect(matrixKey("tag.create")).toBe("category.write");
    expect(matrixKey("payee.update")).toBe("category.write");
    expect(matrixKey("budget.update")).toBe("budget.write");
    expect(matrixKey("rule.create")).toBe("rule.write");
    expect(matrixKey("goal.update")).toBe("goal.write");
    expect(matrixKey("recurring.create")).toBe("recurring.write");
    expect(matrixKey("account.update")).toBe("account.write");
    expect(matrixKey("notification_route.update")).toBe("notification.write");
    expect(matrixKey("provider.write")).toBe("provider.write");
  });
  it("treats secrets, sessions and unknowns as settings", () => {
    for (const a of ["api_token.read", "api_token.create", "backup.read", "totp.enroll", "agent_settings.update", "agent_run.read", "household.update", "nope.nothing", "weird"]) {
      expect(matrixKey(a)).toBe("settings.write");
    }
  });
});

describe("defaults", () => {
  it("read allow, creates and updates ask, deletes bulk settings provider deny", () => {
    expect(DEFAULT_MATRIX.read).toBe("allow");
    expect(DEFAULT_MATRIX["transaction.create"]).toBe("ask");
    expect(DEFAULT_MATRIX["transaction.update"]).toBe("ask");
    expect(DEFAULT_MATRIX["transaction.delete"]).toBe("deny");
    expect(DEFAULT_MATRIX["transaction.bulk"]).toBe("deny");
    expect(DEFAULT_MATRIX["settings.write"]).toBe("deny");
    expect(DEFAULT_MATRIX["provider.write"]).toBe("deny");
  });
  it("resolveMatrix overlays stored levels and ignores junk", () => {
    const m = resolveMatrix({ "transaction.create": "allow", read: "bogus" as never });
    expect(m["transaction.create"]).toBe("allow");
    expect(m.read).toBe("allow");
  });
});

describe("scopes and destructive actions", () => {
  it("scopes match exact, wildcard, entity wildcard and matrix key", () => {
    expect(scopeAllows(["*"], "goal.create")).toBe(true);
    expect(scopeAllows(["transaction.*"], "transaction.delete")).toBe(true);
    expect(scopeAllows(["transaction.*"], "goal.create")).toBe(false);
    expect(scopeAllows(["transaction.read"], "transaction.read")).toBe(true);
    expect(scopeAllows(["transaction.read"], "transaction.create")).toBe(false);
    expect(scopeAllows(["read"], "account.read")).toBe(true);
    expect(scopeAllows(["category.write"], "tag.create")).toBe(true);
  });
  it("flags delete and bulk", () => {
    expect(isDestructiveAction("transaction.delete")).toBe(true);
    expect(isDestructiveAction("transaction.bulk")).toBe(true);
    expect(isDestructiveAction("transaction.create")).toBe(false);
  });
});
