import { DEFAULT_PAYMENT_TERMS, taxableByDefault, toMilli, type CreateItem, type Item, type ItemType, type PaymentNodeInput, type Spec, type Unit, type UpdateItem } from "@setti/contracts";
import { hasCost } from "../../shared/itemTypes";

/**
 * What the item dialog edits: amounts as the text in their inputs ("129.99", "30"), turned into cents
 * and basis points only when saving, so half-typed numbers never round-trip through the server.
 */
export interface Draft {
  type: ItemType;
  name: string;
  description: string;
  unit: Unit;
  rooms: Array<{ areaId: string | null; quantity: string }>;
  cost: string;
  markup: string;
  price: string;
  details: Record<string, string>;
  specs: Spec[];
  taxable: boolean;
  /** The payment schedule as typed; `key` is kept for parts that already exist. Products don't edit theirs. */
  terms: DraftNode[];
}

export interface DraftNode {
  key?: string;
  label: string;
  percent: string;
}

export const DETAIL_FIELDS: Record<ItemType, Array<{ key: string; label: string; type?: "url" }>> = {
  product: [{ key: "brand", label: "Brand" }, { key: "sku", label: "SKU" }, { key: "url", label: "Product page", type: "url" }, { key: "dimensions", label: "Dimensions" }, { key: "finish", label: "Finish" }],
  work: [{ key: "trade", label: "Trade" }, { key: "contractor", label: "Contractor" }],
  service: [],
  allowance: [],
};

export const centsFrom = (text: string) => (text.trim() === "" ? null : Math.round(Number(text) * 100));
export const dollars = (cents: number | null) => (cents === null ? "" : (cents / 100).toFixed(2));
export const bpsFrom = (text: string) => (text.trim() === "" ? null : Math.round(Number(text) * 100));
export const percent = (bps: number | null) => (bps === null ? "" : String(bps / 100));

export function newDraft(type: ItemType, defaultMarkupBps: number): Draft {
  return {
    type, name: "", description: "", unit: type === "service" ? "hr" : type === "work" ? "lot" : "ea",
    rooms: [{ areaId: null, quantity: "1" }],
    cost: "", markup: hasCost(type) ? percent(defaultMarkupBps) : "", price: "",
    details: Object.fromEntries(DETAIL_FIELDS[type].map((field) => [field.key, ""])),
    specs: [],
    taxable: taxableByDefault(type),
    terms: DEFAULT_PAYMENT_TERMS[type].map((node) => ({ key: node.key, label: node.label, percent: percent(node.percentBps) })),
  };
}

export function draftFrom(item: Item): Draft {
  return {
    type: item.type, name: item.name, description: item.description, unit: item.unit,
    rooms: item.placements.map((placement) => ({ areaId: placement.areaId, quantity: String(placement.quantity) })),
    cost: dollars(item.unitCost), markup: percent(item.markupBps), price: dollars(item.unitPrice),
    details: { ...(item.details as Record<string, string>) },
    specs: item.specs,
    taxable: item.taxable,
    terms: item.payment.nodes.map((node) => ({ key: node.key, label: node.label, percent: percent(node.percentBps) })),
  };
}

/** The schedule to save, in basis points; the server checks it adds up to 100%. */
export const termsOf = (draft: Draft): PaymentNodeInput[] =>
  draft.terms.map((node) => ({ ...(node.key && { key: node.key }), label: node.label.trim(), percentBps: bpsFrom(node.percent) ?? 0 }));

/** What's wrong with the schedule as typed, in the words the dialog shows; null when it can be saved. */
export function termsProblem(draft: Draft): string | null {
  if (draft.terms.some((node) => node.label.trim() === "")) return "Name every part of the payment schedule.";
  if (draft.terms.some((node) => (bpsFrom(node.percent) ?? 0) <= 0)) return "Give every part of the payment schedule a percentage above 0.";
  const total = termsOf(draft).reduce((sum, node) => sum + node.percentBps, 0);
  return total === 10000 ? null : `The payment schedule adds up to ${total / 100}%. It needs to add up to 100%.`;
}

const sameTerms = (a: PaymentNodeInput[], b: PaymentNodeInput[]) =>
  JSON.stringify(a.map((node) => [node.key ?? null, node.label, node.percentBps])) === JSON.stringify(b.map((node) => [node.key ?? null, node.label, node.percentBps]));

const placementsOf = (draft: Draft) => draft.rooms.map((room) => ({ areaId: room.areaId, quantity: Number(room.quantity) }));
const specsOf = (draft: Draft) => draft.specs.filter((spec) => spec.label.trim() !== "");

export function createBody(draft: Draft): CreateItem {
  const common = {
    name: draft.name, description: draft.description, unit: draft.unit,
    placements: placementsOf(draft), specs: specsOf(draft), unitPrice: centsFrom(draft.price), taxable: draft.taxable,
  };
  // Left at the type's default, the schedule isn't sent; the API stores the default for the item.
  const paymentTerms = sameTerms(termsOf(draft), DEFAULT_PAYMENT_TERMS[draft.type]) ? undefined : termsOf(draft);
  switch (draft.type) {
    case "product": return { type: "product", ...common, unitCost: centsFrom(draft.cost), details: draft.details };
    case "work": return { type: "work", ...common, paymentTerms, unitCost: centsFrom(draft.cost), details: draft.details };
    case "service": return { type: "service", ...common, paymentTerms };
    case "allowance": return { type: "allowance", ...common, paymentTerms };
  }
}

/** Only what changed since the dialog opened, so a save never overwrites someone else's edit to another field. */
export function changesFrom(draft: Draft, opened: Item): Omit<UpdateItem, "version"> {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const placements = placementsOf(draft);
  const changes: Omit<UpdateItem, "version"> = {};
  if (draft.name.trim() !== opened.name) changes.name = draft.name;
  if (draft.description.trim() !== opened.description) changes.description = draft.description;
  if (draft.unit !== opened.unit) changes.unit = draft.unit;
  if (hasCost(draft.type) && centsFrom(draft.cost) !== opened.unitCost) changes.unitCost = centsFrom(draft.cost);
  if (centsFrom(draft.price) !== opened.unitPrice) changes.unitPrice = centsFrom(draft.price);
  if (!same(placements.map((p) => [p.areaId, toMilli(p.quantity)]), opened.placements.map((p) => [p.areaId, toMilli(p.quantity)]))) changes.placements = placements;
  if (!same(specsOf(draft), opened.specs)) changes.specs = specsOf(draft);
  if (!same(draft.details, opened.details)) changes.details = draft.details;
  if (draft.taxable !== opened.taxable) changes.taxable = draft.taxable;
  if (draft.type !== "product" && !sameTerms(termsOf(draft), opened.payment.nodes)) changes.paymentTerms = termsOf(draft);
  return changes;
}
