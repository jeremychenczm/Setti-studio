import { allocate, DEFAULT_PAYMENT_TERMS, fromMilli, lineAmount, markupOf, paymentMethodOf, taxOn, type Item, type ItemImage, type ItemSummary, type ItemType, type PaymentNodeInput, type Spec, type Unit } from "@setti/contracts";
import type { items } from "./schema.js";

type ItemRow = typeof items.$inferSelect;
export interface PlacementRow {
  itemId: string;
  areaId: string | null;
  areaName: string | null;
  quantityMilli: number;
}

/** A stored schedule: every part has its key. */
export type StoredTerms = Array<Required<PaymentNodeInput>>;

/**
 * An item as the API returns it, with every amount worked out (contracts/money.ts, decisions 21, 40, 41).
 * `placements` must already be in display order (room order, "no room" last): the split of the line
 * across rooms gives leftover cents in that order, so it has to be stable. `taxRateBps` is the project's.
 */
export function toItem(row: ItemRow, placements: PlacementRow[], images: ItemImage[], taxRateBps: number): Item {
  const type = row.type as ItemType;
  const quantityMilli = placements.reduce((sum, placement) => sum + placement.quantityMilli, 0);
  const cost = row.unitCostCents;
  const price = row.unitPriceCents;
  const lineTotal = price === null ? null : lineAmount(price, quantityMilli);
  const costTotal = cost === null ? null : lineAmount(cost, quantityMilli);
  const shares = lineTotal === null ? null : allocate(lineTotal, placements.map((placement) => placement.quantityMilli));
  const tax = lineTotal === null ? null : row.taxable ? taxOn(lineTotal, taxRateBps) : 0;
  const total = lineTotal === null ? null : lineTotal + tax!;
  const nodes = (row.paymentTerms as StoredTerms | null) ?? DEFAULT_PAYMENT_TERMS.product; // only products store none
  const nodeAmounts = total === null ? null : allocate(total, nodes.map((node) => node.percentBps));

  return {
    id: row.id,
    projectId: row.projectId,
    type,
    name: row.name,
    description: row.description,
    unit: row.unit as Unit,
    unitCost: cost,
    unitPrice: price,
    markupBps: markupOf(cost, price),
    quantity: fromMilli(quantityMilli),
    placements: placements.map((placement, index) => ({
      areaId: placement.areaId,
      areaName: placement.areaName,
      quantity: fromMilli(placement.quantityMilli),
      amount: shares?.[index] ?? null,
    })),
    lineTotal,
    costTotal,
    profit: profitOf(type, lineTotal, costTotal),
    taxable: row.taxable,
    tax,
    total,
    payment: {
      method: paymentMethodOf(type),
      nodes: nodes.map((node, index) => ({ key: node.key, label: node.label, percentBps: node.percentBps, amount: nodeAmounts?.[index] ?? null })),
    },
    details: row.details as never, // stored after passing the type's schema
    specs: row.specs as Spec[],
    images,
    removedAt: row.removedAt?.toISOString() ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  } as Item;
}

/** Goods earn their markup; a service fee is the studio's income in full; an allowance is the client's budget, not profit. */
function profitOf(type: ItemType, lineTotal: number | null, costTotal: number | null) {
  if (lineTotal === null) return null;
  if (type === "service") return lineTotal;
  if ((type === "product" || type === "work") && costTotal !== null) return lineTotal - costTotal;
  return null;
}

/** Totals over the items that aren't removed. */
export function summarize(list: Item[]): ItemSummary {
  const active = list.filter((item) => item.removedAt === null);
  const isGoods = (item: Item) => item.type === "product" || item.type === "work";
  return {
    count: active.length,
    unpriced: active.filter((item) => item.lineTotal === null).length,
    withoutCost: active.filter((item) => isGoods(item) && item.lineTotal !== null && item.costTotal === null).length,
    clientTotal: active.reduce((sum, item) => sum + (item.lineTotal ?? 0), 0),
    costTotal: active.reduce((sum, item) => sum + (isGoods(item) ? (item.costTotal ?? 0) : 0), 0),
    profit: active.reduce((sum, item) => sum + (item.profit ?? 0), 0),
    tax: active.reduce((sum, item) => sum + (item.tax ?? 0), 0),
    total: active.reduce((sum, item) => sum + (item.total ?? 0), 0),
  };
}
