import { describe, expect, it } from "vitest";
import { afterSettling, settlePart, type PartMoney } from "./settlement.js";

/*
 * The settlement rules on their own: worked examples, then properties checked over thousands of random
 * parts (a seeded generator, so a failure names the seed that reproduces it).
 */

const holding = (basis: number, target: number, canRehold = true): PartMoney => ({ basis, target, held: basis, paid: 0, canRehold });
const paidPart = (basis: number, target: number, paid = basis): PartMoney => ({ basis, target, held: 0, paid, canRehold: false });

describe("settling one part (examples)", () => {
  it("releases a hold for a part that's no longer owed", () => {
    expect(settlePart(holding(162374, 0))).toEqual({ steps: [{ kind: "release", amount: 162374 }], dueAfter: 0 });
  });

  it("keeps a hold and limits what's charged when the price goes down, and back up to the hold", () => {
    expect(settlePart(holding(162374, 150000)).steps).toEqual([{ kind: "limit", amount: 150000 }]);
    // Review #2: limited to 900.00 in V2, 1,000.00 again in V3: the 1,000.00 hold still covers it.
    expect(settlePart({ basis: 90000, target: 100000, held: 100000, paid: 0, canRehold: false }).steps).toEqual([{ kind: "limit", amount: 100000 }]);
  });

  it("moves a hold up to a higher price, or releases it for the client to hold again when it can't be moved", () => {
    expect(settlePart(holding(162374, 180000)).steps).toEqual([{ kind: "rehold", amount: 180000, replacing: 162374 }]);
    expect(settlePart(holding(162374, 180000, false))).toEqual({ steps: [{ kind: "release", amount: 162374 }], dueAfter: 180000 });
  });

  it("refunds what was paid beyond the new amount, all of it when the part was dropped", () => {
    expect(settlePart(paidPart(300000, 250000)).steps).toEqual([{ kind: "refund", amount: 50000 }]);
    expect(settlePart(paidPart(168870, 0)).steps).toEqual([{ kind: "refund", amount: 168870 }]);
  });

  it("asks for the difference from the basis when a paid part now costs more", () => {
    expect(settlePart(paidPart(300000, 330000)).steps).toEqual([{ kind: "collect", amount: 30000 }]);
  });

  it("does nothing when the target is the basis", () => {
    expect(settlePart(holding(162374, 162374)).steps).toEqual([]);
    expect(settlePart(paidPart(300000, 300000)).steps).toEqual([]);
  });

  it("never collects what the studio waived by charging less, nor refunds what it kept", () => {
    // Held 1,623.74, charged 1,500.00 (studio waived 123.74). Same price in V2: nothing. Higher: only the rise.
    expect(settlePart(paidPart(162374, 162374, 150000)).steps).toEqual([]);
    expect(settlePart(paidPart(162374, 170000, 150000)).steps).toEqual([{ kind: "collect", amount: 7626 }]);
    // Lower, but not below what was charged: the waiver covers it, nothing to do (review #5).
    expect(settlePart(paidPart(162374, 155000, 150000))).toEqual({ steps: [], dueAfter: 0 });
    // Below what was charged: refund down to the new price, from what was actually paid; the waiver is used up.
    expect(settlePart(paidPart(162374, 100000, 150000)).steps).toEqual([{ kind: "refund", amount: 50000 }]);
    // Last round kept 5,000 of a refund (paid 50,000 on a basis of 45,000); now 40,000: refund 5,000, not 10,000.
    expect(settlePart(paidPart(45000, 40000, 50000)).steps).toEqual([{ kind: "refund", amount: 5000 }]);
  });

  it("refuses amounts that aren't whole, non-negative cents", () => {
    expect(() => settlePart(paidPart(-1, 0))).toThrow();
    expect(() => settlePart(paidPart(100, 1.5))).toThrow();
  });
});

/** mulberry32: small, seeded, good enough to spread test cases. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Amounts that hit the edges often: 0, equal to another amount, one cent off, or anything. */
function amount(next: () => number, near: number[]) {
  const pick = next();
  if (pick < 0.15) return 0;
  if (pick < 0.35 && near.length) return near[Math.floor(next() * near.length)]!;
  if (pick < 0.45 && near.length) return Math.max(0, near[Math.floor(next() * near.length)]! + (next() < 0.5 ? -1 : 1));
  return Math.floor(next() * 5_000_000);
}

type Shape = "held" | "limited" | "paid" | "waived" | "kept";

/** A part with money on it, as M4 and earlier settlements can leave it. */
function randomPart(next: () => number): { money: PartMoney; shape: Shape } {
  const basis = 1 + Math.floor(next() * 5_000_000);
  const shapes: Shape[] = ["held", "limited", "paid", "waived", "kept"];
  const shape = shapes[Math.floor(next() * shapes.length)]!;
  const canRehold = next() < 0.7;
  const extra = 1 + Math.floor(next() * basis);
  const money = (held: number, paid: number) => ({ basis, target: amount(next, [basis, held, paid]), held, paid, canRehold });
  if (shape === "held") return { shape, money: money(basis, 0) };
  if (shape === "limited") return { shape, money: money(basis + extra, 0) }; // an earlier settlement limited the hold to the basis
  if (shape === "paid") return { shape, money: money(0, basis) };
  if (shape === "waived") return { shape, money: money(0, basis - Math.min(extra, basis - 1)) }; // charged less than the hold
  return { shape, money: money(0, basis + extra) }; // an earlier refund the studio kept part of
}

const SEEDS = 4000;
const each = (check: (money: PartMoney, shape: Shape, seed: number, next: () => number) => void) => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const next = random(seed);
    const { money, shape } = randomPart(next);
    check(money, shape, seed, next);
  }
};

/** What the client ends up committed to on the part: money a hold can be charged plus what they're asked to hold or pay. */
const committed = (after: ReturnType<typeof afterSettling>) => after.cap + after.dueAfter + after.paid + after.toCollect;

/** The next round's facts once this one is done: the client paid what was asked and held what was left to hold. */
function nextRound(money: PartMoney, target: number) {
  const after = afterSettling(money, settlePart(money));
  const held = after.dueAfter || after.held;
  return { basis: after.basis, target, held, paid: after.paid + after.toCollect, canRehold: money.canRehold };
}

describe("settling one part (properties over random parts)", () => {
  it("brings the part to the new amount, plus what was kept before, or minus a waiver that still stands", () => {
    each((money, shape, seed) => {
      const after = afterSettling(money, settlePart(money));
      const label = `seed ${seed}: ${JSON.stringify(money)}`;
      const kept = Math.max(money.paid - money.basis, 0);
      const waived = Math.max(money.basis - money.paid, 0);
      if (shape === "held" || shape === "limited") expect(after.cap + after.dueAfter, label).toBe(money.target);
      if (shape === "paid" || shape === "kept") expect(after.paid + after.toCollect, label).toBe(money.target + kept);
      if (shape === "waived") {
        // The waiver stands until a refund brings the part down to exactly the new price.
        const expected = money.target >= money.basis ? money.target - waived : money.target >= money.paid ? money.paid : money.target;
        expect(after.paid + after.toCollect, label).toBe(expected);
      }
      if (after.dueAfter > 0) expect(after.held, label).toBe(0);
    });
  });

  it("acts on a hold with the right amounts: all of it released, the limit at the new price, a new hold above the old", () => {
    each((money, _shape, seed) => {
      const label = `seed ${seed}: ${JSON.stringify(money)}`;
      for (const step of settlePart(money).steps) {
        if (step.kind === "release") expect(step.amount, label).toBe(money.held);
        if (step.kind === "limit") expect([step.amount, step.amount <= money.held], label).toEqual([money.target, true]);
        if (step.kind === "rehold") expect([step.amount, step.replacing, step.amount > money.held, money.canRehold], label).toEqual([money.target, money.held, true, true]);
      }
    });
  });

  it("never refunds more than was paid or than the drop from the basis, and only when the amount went down", () => {
    each((money, _shape, seed) => {
      for (const step of settlePart(money).steps) {
        if (step.kind !== "refund") continue;
        expect(step.amount, `seed ${seed}`).toBeGreaterThan(0);
        expect(step.amount, `seed ${seed}`).toBeLessThanOrEqual(money.paid);
        expect(step.amount, `seed ${seed}`).toBeLessThanOrEqual(money.basis - money.target);
      }
    });
  });

  it("asks for exactly the rise above the basis, and only on a part that was paid", () => {
    each((money, _shape, seed) => {
      const collect = settlePart(money).steps.find((step) => step.kind === "collect");
      if (collect) expect([money.paid > 0, collect.amount], `seed ${seed}`).toEqual([true, money.target - money.basis]);
      else if (money.paid > 0) expect(money.target > money.basis, `seed ${seed}`).toBe(false);
    });
  });

  it("does at most one thing to a hold, and never both refunds and collects", () => {
    each((money, _shape, seed) => {
      const kinds = settlePart(money).steps.map((step) => step.kind);
      expect(kinds.filter((kind) => kind === "release" || kind === "rehold" || kind === "limit").length, `seed ${seed}`).toBeLessThanOrEqual(1);
      expect(kinds.includes("refund") && kinds.includes("collect"), `seed ${seed}`).toBe(false);
      for (const step of settlePart(money).steps) expect(step.amount, `seed ${seed}`).toBeGreaterThan(0);
    });
  });

  it("leaves nothing held on a part that's no longer owed, and refunds it down to what was kept before", () => {
    each((money, _shape, seed) => {
      const dropped = { ...money, target: 0 };
      const after = afterSettling(dropped, settlePart(dropped));
      expect([after.held, after.cap, after.toCollect, after.dueAfter], `seed ${seed}`).toEqual([0, 0, 0, 0]);
      expect(after.paid, `seed ${seed}`).toBe(Math.max(money.paid - money.basis, 0));
    });
  });

  // A waiver absorbs later price drops, so a waived part's path matters (a rise then a fall keeps less of it):
  // its rules are pinned by the examples above, not here.
  it("ends in the same place over two versions as over one, for parts without a waiver", () => {
    each((money, shape, seed, next) => {
      if (shape === "waived") return;
      const later = amount(next, [money.basis, money.target]);
      const twoRounds = nextRound(money, later);
      const direct = afterSettling({ ...money, target: later }, settlePart({ ...money, target: later }));
      // Nothing left on the part after the first round: the next version asks for it afresh, outside settling.
      const viaTwo = twoRounds.held === 0 && twoRounds.paid === 0 ? later : committed(afterSettling(twoRounds, settlePart(twoRounds)));
      expect(viaTwo, `seed ${seed}: ${JSON.stringify(money)} then ${later}`).toBe(committed(direct));
    });
  });

  it("keeps what the studio keeps of a refund through the next round", () => {
    each((money, _shape, seed, next) => {
      const settled = settlePart({ ...money, held: 0 });
      const refund = settled.steps.find((step) => step.kind === "refund");
      if (!refund) return;
      const kept = Math.floor(next() * refund.amount);
      const after = afterSettling({ ...money, held: 0 }, settled, kept);
      const later = Math.floor(next() * money.target);
      const round = settlePart({ basis: after.basis, target: later, held: 0, paid: after.paid, canRehold: false });
      const refundLater = round.steps.find((step) => step.kind === "refund")?.amount ?? 0;
      expect(refundLater, `seed ${seed}`).toBe(after.basis - later);
    });
  });

  it("gives the same steps for the same facts", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const { money } = randomPart(random(seed));
      expect(settlePart(money)).toEqual(settlePart({ ...money }));
    }
  });
});
