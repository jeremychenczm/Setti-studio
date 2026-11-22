/*
 * Settling changes after payment (M5, decisions 56–65): for one schedule part, the steps that bring the
 * money on it from what it was booked against (its basis) to what the latest signed version owes (its
 * target). Pure: no database, no provider. The same facts always give the same steps.
 *
 * Settling compares the basis with the target, not the money with the target (decisions 59, 60): what the
 * studio kept when it refunded less is never refunded later, and what it gave up when it charged less (a
 * lower price, or another reason) is the client's for good, in every later version (Owner, 2026-11-22).
 * Charging less for fewer units isn't giving anything up: a newer version that lowers the quantity settles it.
 */

export type SettlementStep =
  /** Let the hold go: the part isn't owed any more, or the hold can't be moved up to the new amount. */
  | { kind: "release"; amount: number }
  /** The hold stays; the most that can be charged from it becomes the new amount (decision 57). */
  | { kind: "limit"; amount: number }
  /** Hold the higher amount with the same saved method; the old hold goes only once the new one is in place. */
  | { kind: "rehold"; amount: number; replacing: number }
  /** Give back what was paid beyond the new amount, by payment (decision 59: the studio may keep part of it). */
  | { kind: "refund"; amount: number }
  /** Ask the client for what the new amount adds to the basis (decisions 58, 65). */
  | { kind: "collect"; amount: number };

export interface PartMoney {
  /** What the money on the part was last booked against. */
  basis: number;
  /** What the latest signed version owes for the part; 0 when it was dropped or rejected. */
  target: number;
  /** On a live hold now. */
  held: number;
  /** Charged and not refunded, counting refunds still moving. */
  paid: number;
  /** The hold can be moved up without the client: the provider holds, and the hold's own saved method is still there. */
  canRehold: boolean;
  /** What the studio gave up for good by charging less than the basis (not for fewer units): never collected again. */
  waived: number;
}

export interface PartSettlement {
  steps: SettlementStep[];
  /** Owed and not covered by any step: a released hold the client is asked to hold again in the portal. */
  dueAfter: number;
}

function wholeCents(values: Record<string, number>) {
  for (const [name, value] of Object.entries(values)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`settlePart: ${name} must be whole cents, not ${value}`);
  }
}

/**
 * The steps for one part with money on it. A hold is released when nothing is owed, kept with a new
 * charge limit when it covers the new amount, and moved up when it doesn't (or released for the client
 * to hold again when it can't be moved). Payments beyond the new amount, less what the studio gave up,
 * are refunded, never more than was paid; a paid part that now owes more asks for the rise above the
 * basis. No steps means nothing to settle, even when the basis and the target differ (fewer units
 * charged for cover the drop).
 */
export function settlePart({ basis, target, held, paid, canRehold, waived }: PartMoney): PartSettlement {
  wholeCents({ basis, target, held, paid, waived });
  const steps: SettlementStep[] = [];
  let dueAfter = 0;
  if (target === basis) return { steps, dueAfter };

  if (held > 0) {
    if (target === 0) steps.push({ kind: "release", amount: held });
    // Review #2: a hold an earlier settlement limited covers a price that went back up; no new hold needed.
    else if (target <= held) steps.push({ kind: "limit", amount: target });
    else if (canRehold) steps.push({ kind: "rehold", amount: target, replacing: held });
    else {
      steps.push({ kind: "release", amount: held });
      dueAfter = target;
    }
  }
  if (paid > 0) {
    // What was paid against the basis (not what was kept from an earlier refund), plus what was given up, down to the new amount.
    const refund = Math.min(paid, Math.min(paid, basis) + waived - target);
    if (target < basis && refund > 0) steps.push({ kind: "refund", amount: refund });
    if (target > basis) steps.push({ kind: "collect", amount: target - basis });
  }
  return { steps, dueAfter };
}

/** Where the money stands once the steps are done, `kept` being the part of a refund the studio kept (decision 59). */
export function afterSettling(money: PartMoney, settled: PartSettlement, kept = 0) {
  let held = money.held;
  let cap = money.held > 0 ? Math.min(money.held, money.basis) : 0;
  let paid = money.paid;
  let toCollect = 0;
  for (const step of settled.steps) {
    if (step.kind === "release") held = cap = 0;
    if (step.kind === "limit") cap = step.amount;
    if (step.kind === "rehold") held = cap = step.amount;
    if (step.kind === "refund") paid -= step.amount - kept;
    if (step.kind === "collect") toCollect += step.amount;
  }
  // A part with nothing to do keeps its basis (review #5): settling records nothing for it.
  return { held, cap, paid, toCollect, dueAfter: settled.dueAfter, basis: settled.steps.length || settled.dueAfter ? money.target : money.basis };
}
