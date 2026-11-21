import type { ItemType } from "@setti/contracts";
import type { Tone } from "./ui";

/** How each item type is named and marked, studio and client portal alike; the order is the Type grouping and the type picker. */
export const TYPES: Record<ItemType, { label: string; plural: string; tone: Tone; hint: string }> = {
  product: { label: "Product", plural: "Products", tone: "info", hint: "Furniture, lighting, fabric: things you order from a supplier." },
  work: { label: "Work package", plural: "Work packages", tone: "warning", hint: "A trade's scope, like kitchen plumbing or joinery, priced as one package." },
  service: { label: "Service fee", plural: "Service fees", tone: "success", hint: "Your design fees, by phase or by the hour." },
  allowance: { label: "Allowance", plural: "Allowances", tone: "neutral", hint: "A budget held for something not chosen yet." },
};

export const TYPE_ORDER = Object.keys(TYPES) as ItemType[];

/** Goods have a cost and a markup; fees and allowances have a client price only. */
export const hasCost = (type: ItemType) => type === "product" || type === "work";
