import { z } from "zod";

/**
 * Money rules shared by the API and every client, so a total is computed the same way everywhere.
 * Amounts are integer cents in the project's currency. Quantities travel as numbers with up to three
 * decimals and are stored as integer thousandths ("milli"), so 2.5 m² is 2500.
 */

export const Currency = z.enum(["USD", "EUR", "GBP", "CAD", "AUD"]);
export type Currency = z.infer<typeof Currency>;

export const toMilli = (quantity: number) => Math.round(quantity * 1000);
export const fromMilli = (milli: number) => milli / 1000;

/**
 * numerator / denominator (denominator > 0), rounded half away from zero: 2502.5 → 2503 and −2502.5 → −2503,
 * so a credit rounds like the charge it reverses. BigInt so large lines keep every cent.
 */
function divideRounded(numerator: bigint, denominator: bigint) {
  const sign = numerator < 0n ? -1n : 1n;
  return sign * ((numerator * sign * 2n + denominator) / (denominator * 2n));
}

/** Unit amount × quantity, rounded half away from zero to the cent: one line of a list. Lines are rounded first, then summed. */
export const lineAmount = (unitCents: number, quantityMilli: number) =>
  Number(divideRounded(BigInt(unitCents) * BigInt(quantityMilli), 1000n));

/** The client unit price for a unit cost and a markup in basis points (3000 = 30%), rounded half away from zero. */
export const priceFromMarkup = (costCents: number, markupBps: number) =>
  Number(divideRounded(BigInt(costCents) * BigInt(10000 + markupBps), 10000n));

/** Tax on one line: the line total × the rate in basis points (825 = 8.25%), rounded half away from zero to the cent. */
export const taxOn = (lineCents: number, rateBps: number) =>
  Number(divideRounded(BigInt(lineCents) * BigInt(rateBps), 10000n));

/** The markup a unit cost and a client unit price imply, in basis points; null without a positive cost or a price. */
export const markupOf = (costCents: number | null, priceCents: number | null) =>
  costCents && priceCents !== null ? Math.round(((priceCents - costCents) * 10000) / costCents) : null;

/**
 * Split a total across positive weights in proportion, to the cent, so the parts add up to the total
 * exactly: each part gets its floor, and the cents left over go to the largest remainders (ties to the
 * earlier part, so callers pass weights in a stable order). A negative total (a refund) splits the same
 * way with the sign flipped. Used to show one item's amount per room.
 */
export function allocate(total: number, weights: number[]): number[] {
  if (total < 0) return allocate(-total, weights).map((part) => -part);
  const sum = BigInt(weights.reduce((a, b) => a + b, 0));
  const exact = weights.map((weight) => BigInt(total) * BigInt(weight));
  const parts = exact.map((value) => Number(value / sum));
  let left = total - parts.reduce((a, b) => a + b, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value % sum }))
    .sort((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1));
  for (const { index } of byRemainder) {
    if (left === 0) break;
    parts[index]! += 1;
    left -= 1;
  }
  return parts;
}
