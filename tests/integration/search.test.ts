import { vi } from "vitest";

vi.mock("@/server/permissions", () => ({ checkPermission: () => {} }));

import { describe, expect, it } from "vitest";
import { makeUser, db } from "./helpers";
import { account } from "@/db/schema/accounts";
import { category, payee } from "@/db/schema/categorization";
import { contact, project } from "@/db/schema/shared";
import { NotFoundError, ValidationError } from "@/server/errors";
import { globalSearch } from "@/server/services/search";
import {
  createSavedView,
  deleteSavedView,
  getSavedView,
  listSavedViews,
  updateSavedView,
} from "@/server/services/saved-views";
import { createTransaction } from "@/server/services/transactions";

describe("globalSearch", () => {
  it("finds across entities with ILIKE and trigram similarity; household scoped", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const h = a.ctx.householdId;
    const [acct] = await db.insert(account).values({ householdId: h, name: "Emirates Checking", type: "bank", currency: "USD" }).returning();
    const [hiddenAcct] = await db
      .insert(account)
      .values({ householdId: h, name: "Emirates Secret", type: "bank", currency: "USD", agentVisible: false })
      .returning();
    await db.insert(category).values({ householdId: h, name: "Emirates Fees" });
    await db.insert(payee).values({ householdId: h, name: "Spinneys" });
    await db.insert(contact).values({ householdId: h, name: "Emirati Friend", email: "f@example.test" });
    await db.insert(project).values({ householdId: h, name: "Emirates Trip" });
    await createTransaction(a.ctx, { accountId: acct.id, date: "2025-09-01", amount: -4250, payeeName: "Spinneys", notes: "weekly shop" });
    await createTransaction(a.ctx, { accountId: hiddenAcct.id, date: "2025-09-01", amount: -777, notes: "secret shop" });

    const r = await globalSearch(a.ctx, { q: "emirates" });
    expect(r.accounts.map((x) => x.label).sort()).toEqual(["Emirates Checking", "Emirates Secret"]);
    expect(r.categories.map((x) => x.label)).toEqual(["Emirates Fees"]);
    expect(r.projects.map((x) => x.label)).toEqual(["Emirates Trip"]);
    expect(r.contacts.map((x) => x.label)).toEqual(["Emirati Friend"]);

    // trigram: typo still finds the payee
    const typo = await globalSearch(a.ctx, { q: "Spinnes" });
    expect(typo.payees.map((x) => x.label)).toEqual(["Spinneys"]);

    // transactions by payee, notes, and exact amount
    expect((await globalSearch(a.ctx, { q: "Spinneys" })).transactions).toHaveLength(1);
    expect((await globalSearch(a.ctx, { q: "weekly" })).transactions).toHaveLength(1);
    expect((await globalSearch(a.ctx, { q: "42.50" })).transactions).toHaveLength(1);

    // other household sees nothing
    const rb = await globalSearch(b.ctx, { q: "emirates" });
    expect(Object.values(rb).flat()).toHaveLength(0);

    // agent: hidden account and its transactions are excluded
    const agent = { ...a.ctx, actor: "agent" as const };
    const ra = await globalSearch(agent, { q: "emirates" });
    expect(ra.accounts.map((x) => x.label)).toEqual(["Emirates Checking"]);
    expect((await globalSearch(agent, { q: "secret" })).transactions).toHaveLength(0);
    expect((await globalSearch(a.ctx, { q: "secret" })).transactions).toHaveLength(1);

    // wildcard characters are literal
    expect((await globalSearch(a.ctx, { q: "100%" })).transactions).toHaveLength(0);
    await expect(globalSearch(a.ctx, { q: "  " })).rejects.toThrow(ValidationError);
  });
});

describe("saved views", () => {
  it("CRUD with filter validation and visibility", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const v = await createSavedView(a.ctx, {
      name: "Big spends",
      filter: { amountMin: 10000, status: "cleared", dateFrom: "2025-01-01" },
      sort: { sortBy: "amount", sortDir: "desc" },
    });
    expect(v.filter).toMatchObject({ amountMin: "10000", status: ["cleared"], includeDrafts: false });

    await expect(createSavedView(a.ctx, { name: "bad", filter: { dateFrom: "nope" } })).rejects.toThrow(ValidationError);
    await expect(updateSavedView(a.ctx, { id: v.id, filter: { status: "bogus" } })).rejects.toThrow(ValidationError);

    expect((await listSavedViews(a.ctx, { scope: "transactions" })).map((x) => x.id)).toEqual([v.id]);
    expect(await listSavedViews(b.ctx, {})).toHaveLength(0);
    await expect(getSavedView(b.ctx, { id: v.id })).rejects.toThrow(NotFoundError);
    await expect(deleteSavedView(b.ctx, { id: v.id })).rejects.toThrow(NotFoundError);

    const u = await updateSavedView(a.ctx, { id: v.id, name: "Renamed", shared: true });
    expect(u.name).toBe("Renamed");
    expect(u.userId).toBeNull();

    await deleteSavedView(a.ctx, { id: v.id });
    expect(await listSavedViews(a.ctx, {})).toHaveLength(0);
  });
});
