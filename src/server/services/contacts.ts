import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { contact } from "@/db/schema/shared";
import { NotFoundError } from "../errors";
import { defineService } from "../service";

const optText = (max: number) => z.string().trim().max(max).nullable().optional();

export const createContact = defineService({
  name: "contact.create",
  action: "contact.create",
  write: true,
  input: z.object({
    name: z.string().trim().min(1).max(80),
    email: optText(200),
    phone: optText(40),
    notes: optText(2000),
  }),
  async handler(ctx, input, tx, { record }) {
    const [row] = await tx
      .insert(contact)
      .values({
        householdId: ctx.householdId,
        name: input.name,
        email: input.email || null,
        phone: input.phone || null,
        notes: input.notes || null,
      })
      .returning();
    await record("contact", row.id, "create", null, row);
    return row;
  },
});

export const listContacts = defineService({
  name: "contact.list",
  action: "contact.read",
  write: false,
  input: z.object({}),
  async handler(ctx, _input, tx) {
    return tx
      .select()
      .from(contact)
      .where(and(eq(contact.householdId, ctx.householdId), isNull(contact.deletedAt)))
      .orderBy(asc(contact.name));
  },
});

export const getContact = defineService({
  name: "contact.get",
  action: "contact.read",
  write: false,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx) {
    const [row] = await tx
      .select()
      .from(contact)
      .where(and(eq(contact.id, input.id), eq(contact.householdId, ctx.householdId), isNull(contact.deletedAt)));
    if (!row) throw new NotFoundError("Contact not found");
    return row;
  },
});

export const updateContact = defineService({
  name: "contact.update",
  action: "contact.update",
  write: true,
  input: z.object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(80).optional(),
    email: optText(200),
    phone: optText(40),
    notes: optText(2000),
  }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx
      .select()
      .from(contact)
      .where(and(eq(contact.id, input.id), eq(contact.householdId, ctx.householdId), isNull(contact.deletedAt)));
    if (!before) throw new NotFoundError("Contact not found");
    const set: Partial<typeof contact.$inferInsert> = { updatedAt: new Date() };
    if (input.name !== undefined) set.name = input.name;
    if (input.email !== undefined) set.email = input.email || null;
    if (input.phone !== undefined) set.phone = input.phone || null;
    if (input.notes !== undefined) set.notes = input.notes || null;
    const [after] = await tx
      .update(contact)
      .set(set)
      .where(and(eq(contact.id, input.id), eq(contact.householdId, ctx.householdId)))
      .returning();
    await record("contact", input.id, "update", before, after);
    return after;
  },
});

export const deleteContact = defineService({
  name: "contact.delete",
  action: "contact.delete",
  write: true,
  input: z.object({ id: z.uuid() }),
  async handler(ctx, input, tx, { record }) {
    const [before] = await tx
      .select()
      .from(contact)
      .where(and(eq(contact.id, input.id), eq(contact.householdId, ctx.householdId), isNull(contact.deletedAt)));
    if (!before) throw new NotFoundError("Contact not found");
    const now = new Date();
    const [after] = await tx
      .update(contact)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(eq(contact.id, input.id), eq(contact.householdId, ctx.householdId)))
      .returning();
    await record("contact", input.id, "delete", before, after);
    return after;
  },
});
