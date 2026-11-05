import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { makeUser, db } from "./helpers";
import { changeRecord } from "@/db/schema/audit";
import { household } from "@/db/schema/identity";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { getHousehold, updateHousehold } from "@/server/services/household";
import { listSessions, revokeSession } from "@/server/services/auth";
import type { Context } from "@/server/context";

describe("tenant isolation", () => {
  it("household A ctx only ever sees household A", async () => {
    const a = await makeUser();
    const b = await makeUser();
    expect(a.ctx.householdId).not.toBe(b.ctx.householdId);

    const ha = await getHousehold(a.ctx, {});
    const hb = await getHousehold(b.ctx, {});
    expect(ha.id).toBe(a.ctx.householdId);
    expect(hb.id).toBe(b.ctx.householdId);
  });

  it("A cannot update B (update touches only own household)", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await updateHousehold(a.ctx, { name: "A renamed" });

    const [rowB] = await db.select().from(household).where(eq(household.id, b.ctx.householdId));
    expect(rowB.name).not.toBe("A renamed");
    const [rowA] = await db.select().from(household).where(eq(household.id, a.ctx.householdId));
    expect(rowA.name).toBe("A renamed");
  });

  it("forged ctx pointing A's user at B's household finds nothing it can use for A", async () => {
    const a = await makeUser();
    const b = await makeUser();
    // A caller can never be handed B's householdId by the app (it comes from the session join),
    // but even a ctx with a random household id must not read anything.
    const bogus: Context = { ...a.ctx, householdId: "00000000-0000-7000-8000-000000000000" };
    await expect(getHousehold(bogus, {})).rejects.toThrow(/not found/i);
    // And B's data is untouched by A's writes.
    await updateHousehold(a.ctx, { name: "Only A" });
    expect((await getHousehold(b.ctx, {})).name).not.toBe("Only A");
  });

  it("sessions: A cannot list or revoke B's sessions", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const listA = await listSessions(a.ctx, {});
    expect(listA.every((s) => s.id !== b.ctx.sessionId)).toBe(true);
    await expect(revokeSession(a.ctx, { sessionId: (b.ctx as Context & { sessionId: string }).sessionId })).rejects.toThrow(
      /not found/i,
    );
  });

  it("change records are household-scoped and carry the actor", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await updateHousehold(a.ctx, { name: "Audited" });
    const recA = await db.select().from(changeRecord).where(eq(changeRecord.householdId, a.ctx.householdId));
    const recB = await db.select().from(changeRecord).where(eq(changeRecord.householdId, b.ctx.householdId));
    expect(recA).toHaveLength(1);
    expect(recA[0]).toMatchObject({ entity: "household", op: "update", actor: "user", entityId: a.ctx.householdId });
    expect((recA[0].after as { name: string }).name).toBe("Audited");
    expect(recB).toHaveLength(0);
  });

  it("viewer cannot write; agent denied by permission hook", async () => {
    const a = await makeUser();
    await expect(updateHousehold({ ...a.ctx, role: "viewer" }, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateHousehold({ ...a.ctx, role: "member" }, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateHousehold({ ...a.ctx, actor: "agent" }, { name: "x" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateHousehold(a.ctx, { timezone: "Mars/Base" })).rejects.toBeInstanceOf(ValidationError);
  });
});
