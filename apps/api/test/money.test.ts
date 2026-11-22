import { describe, expect, it } from "vitest";
import { allocate, lineAmount, markupOf, priceFromMarkup, taxOn, toMilli } from "@setti/contracts";

describe("money", () => {
  it("rounds each line half up to the cent", () => {
    expect(lineAmount(1999, toMilli(3))).toBe(5997);
    expect(lineAmount(1001, toMilli(2.5))).toBe(2503); // 2502.5 → 2503
    expect(lineAmount(333, toMilli(0.5))).toBe(167); // 166.5 → 167
    expect(lineAmount(1, toMilli(0.001))).toBe(0); // 0.001 → 0
    expect(lineAmount(-1001, toMilli(2.5))).toBe(-2503); // a credit rounds like the charge it reverses
  });

  it("keeps every cent on lines too large for floating point", () => {
    // 9,000,000,001 × 100,000,001 = 900,000,009,100,000,001 (past 2^53) / 1000 → 900,000,009,100,000
    expect(lineAmount(9_000_000_001, 100_000_001)).toBe(900_000_009_100_000);
  });

  it("taxes a line half away from zero to the cent (decision 40)", () => {
    expect(taxOn(10000, 825)).toBe(825);
    expect(taxOn(1000, 825)).toBe(83); // 82.5 → 83
    expect(taxOn(1999, 1000)).toBe(200); // 199.9 → 200
    expect(taxOn(-1000, 825)).toBe(-83); // a credit's tax rounds like the charge it reverses
    expect(taxOn(12345, 0)).toBe(0);
    expect(taxOn(900_000_009_100_000, 1)).toBe(90_000_000_910); // past 2^53 before dividing
  });

  it("turns a cost and a markup into a price and back", () => {
    expect(priceFromMarkup(10000, 3000)).toBe(13000);
    expect(priceFromMarkup(999, 3333)).toBe(1332); // 1331.9667 → 1332
    expect(priceFromMarkup(5000, 0)).toBe(5000);
    expect(markupOf(10000, 13000)).toBe(3000);
    expect(markupOf(999, 1332)).toBe(3333);
    expect(markupOf(10000, 8000)).toBe(-2000);
    expect(markupOf(null, 13000)).toBeNull();
    expect(markupOf(0, 13000)).toBeNull();
    expect(markupOf(10000, null)).toBeNull();
  });

  it("splits a line across rooms so the parts add up to the line exactly", () => {
    expect(allocate(1000, [1, 1, 1])).toEqual([334, 333, 333]);
    expect(allocate(10001, [2000, 1000])).toEqual([6667, 3334]); // 6667.33 / 3333.67 → the larger remainder gets the cent
    expect(allocate(5997, [toMilli(1), toMilli(1.5), toMilli(0.5)])).toEqual([1999, 2999, 999]); // 1999, 2998.5, 999.5
    expect(allocate(-1000, [1, 1, 1])).toEqual([-334, -333, -333]);
    for (const [total, weights] of [[1, [1, 1, 1]], [99999, [7, 13, 1, 29]], [0, [3, 4]], [-10001, [2, 1]]] as const) {
      expect(allocate(total, [...weights]).reduce((a, b) => a + b, 0)).toBe(total);
    }
  });
});
