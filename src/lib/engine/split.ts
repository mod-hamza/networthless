/**
 * Shared-expense splitting + IOU balances (PRD 6.8). Money = bigint minor units.
 * Remainder rule (largest remainder, deterministic): each participant gets floor(total * weight / sumWeights);
 * leftover minor units go one each to the largest fractional remainders, ties broken by participant order.
 * Result always sums exactly to `total`. Negative totals (refunds) split by magnitude and keep the sign.
 */
export type SplitParticipant = {
  id: string;
  /** exact mode: this participant's amount. */
  amount?: bigint;
  /** percent mode: basis points (2500 = 25%). Must sum to 10000. */
  percentBps?: number;
  /** shares mode: positive integer weight. */
  shares?: number;
};

export type SplitMode = "equal" | "exact" | "percent" | "shares";
export type SplitShare = { id: string; amount: bigint };

function allocate(total: bigint, weights: bigint[]): bigint[] {
  const sum = weights.reduce((s, w) => s + w, 0n);
  if (sum <= 0n) throw new RangeError("Split weights must have a positive sum");
  const neg = total < 0n;
  const t = neg ? -total : total;
  const base = weights.map((w) => (t * w) / sum);
  const rem = weights.map((w) => (t * w) % sum);
  let left = t - base.reduce((s, b) => s + b, 0n);
  const order = weights.map((_, i) => i).sort((a, b) => (rem[a]! === rem[b]! ? a - b : rem[a]! > rem[b]! ? -1 : 1));
  for (const i of order) {
    if (left <= 0n) break;
    base[i]! += 1n;
    left -= 1n;
  }
  return neg ? base.map((b) => -b) : base;
}

export function splitExpense(total: bigint, mode: SplitMode, participants: SplitParticipant[]): SplitShare[] {
  if (participants.length === 0) throw new RangeError("Need at least one participant");
  if (new Set(participants.map((p) => p.id)).size !== participants.length) {
    throw new RangeError("Duplicate participant id");
  }
  let amounts: bigint[];
  switch (mode) {
    case "equal":
      amounts = allocate(total, participants.map(() => 1n));
      break;
    case "exact": {
      amounts = participants.map((p) => {
        if (p.amount === undefined) throw new RangeError(`Missing amount for ${p.id}`);
        return p.amount;
      });
      const sum = amounts.reduce((s, a) => s + a, 0n);
      if (sum !== total) throw new RangeError(`Exact amounts sum to ${sum}, expected ${total}`);
      break;
    }
    case "percent": {
      const w = participants.map((p) => {
        if (p.percentBps === undefined || !Number.isInteger(p.percentBps) || p.percentBps < 0) {
          throw new RangeError(`Invalid percentBps for ${p.id}`);
        }
        return BigInt(p.percentBps);
      });
      if (w.reduce((s, x) => s + x, 0n) !== 10_000n) throw new RangeError("Percentages must sum to 100%");
      amounts = allocate(total, w);
      break;
    }
    case "shares": {
      const w = participants.map((p) => {
        if (p.shares === undefined || !Number.isInteger(p.shares) || p.shares < 0) {
          throw new RangeError(`Invalid shares for ${p.id}`);
        }
        return BigInt(p.shares);
      });
      amounts = allocate(total, w);
      break;
    }
  }
  return participants.map((p, i) => ({ id: p.id, amount: amounts[i]! }));
}

export type SharedExpense = {
  payerId: string;
  currency: string;
  /** Output of splitExpense: everyone's share, including the payer's and the owner's. */
  shares: SplitShare[];
};

/** amount > 0: contact paid the owner; amount < 0: owner paid the contact. */
export type Settlement = { contactId: string; currency: string; amount: bigint };

export type ContactBalance = { contactId: string; currency: string; balance: bigint };

/**
 * Per contact, per currency (never netted across currencies). balance > 0: contact owes the owner (receivable);
 * balance < 0: owner owes the contact (payable). Only owner<->contact flows count: if the owner paid, every other
 * participant owes their share; if a contact paid, the owner owes the owner's share to that contact.
 * Debts between two other participants are not the owner's business. Zero balances are omitted.
 */
export function contactBalances(ownerId: string, expenses: SharedExpense[], settlements: Settlement[] = []): ContactBalance[] {
  const map = new Map<string, Map<string, bigint>>();
  const bump = (contact: string, cur: string, delta: bigint) => {
    let m = map.get(contact);
    if (!m) map.set(contact, (m = new Map()));
    m.set(cur, (m.get(cur) ?? 0n) + delta);
  };
  for (const e of expenses) {
    if (e.payerId === ownerId) {
      for (const s of e.shares) if (s.id !== ownerId) bump(s.id, e.currency, s.amount);
    } else {
      const mine = e.shares.find((s) => s.id === ownerId);
      if (mine) bump(e.payerId, e.currency, -mine.amount);
    }
  }
  for (const s of settlements) bump(s.contactId, s.currency, -s.amount);
  const out: ContactBalance[] = [];
  for (const [contactId, m] of map) {
    for (const [currency, balance] of m) if (balance !== 0n) out.push({ contactId, currency, balance });
  }
  return out.sort((a, b) => (a.contactId === b.contactId ? (a.currency < b.currency ? -1 : 1) : a.contactId < b.contactId ? -1 : 1));
}

/** The owner's own spending for an expense: just their share (0 if not a participant). */
export function ownerShare(ownerId: string, shares: SplitShare[]): bigint {
  return shares.find((s) => s.id === ownerId)?.amount ?? 0n;
}
