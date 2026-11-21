import { toMilli, type CreateItem, type Item, type ItemType, type Spec, type Unit, type UpdateItem } from "@setti/contracts";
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
  };
}

export function draftFrom(item: Item): Draft {
  return {
    type: item.type, name: item.name, description: item.description, unit: item.unit,
    rooms: item.placements.map((placement) => ({ areaId: placement.areaId, quantity: String(placement.quantity) })),
    cost: dollars(item.unitCost), markup: percent(item.markupBps), price: dollars(item.unitPrice),
    details: { ...(item.details as Record<string, string>) },
    specs: item.specs,
  };
}

const placementsOf = (draft: Draft) => draft.rooms.map((room) => ({ areaId: room.areaId, quantity: Number(room.quantity) }));
const specsOf = (draft: Draft) => draft.specs.filter((spec) => spec.label.trim() !== "");

export function createBody(draft: Draft): CreateItem {
  const common = {
    name: draft.name, description: draft.description, unit: draft.unit,
    placements: placementsOf(draft), specs: specsOf(draft), unitPrice: centsFrom(draft.price),
  };
  switch (draft.type) {
    case "product": return { type: "product", ...common, unitCost: centsFrom(draft.cost), details: draft.details };
    case "work": return { type: "work", ...common, unitCost: centsFrom(draft.cost), details: draft.details };
    case "service": return { type: "service", ...common };
    case "allowance": return { type: "allowance", ...common };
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
  return changes;
}
