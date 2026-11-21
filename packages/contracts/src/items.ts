import { z } from "zod";
import { RecordVersion } from "./common.js";

export const ItemType = z.enum(["product", "work", "service", "allowance"]);
export type ItemType = z.infer<typeof ItemType>;

export const Unit = z.enum(["ea", "set", "pair", "lot", "hr", "day", "m", "m²", "ft", "ft²", "yd", "yd²"]);
export type Unit = z.infer<typeof Unit>;

const text = (max: number) => z.string().trim().max(max);

/**
 * Integer cents, never negative on an item (credits only appear in settlement, M5). The caps keep a
 * line (price × quantity) far inside the numbers JavaScript counts exactly: $10M × 100,000 = $1T.
 */
const Cents = z.number().int().min(0).max(1_000_000_000);

/** Up to three decimals (2.5 m², 0.125 lot); stored as integer thousandths. */
const Quantity = z.number().gt(0).max(100_000)
  .refine((value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6, "Use at most 3 decimal places.");

/**
 * A product's descriptive fields, shared with the product library so copying between the two never
 * trips over a length limit.
 */
export const productFields = {
  brand: text(120),
  sku: text(80),
  url: z.union([z.httpUrl(), z.literal("")]), // http(s) only: no javascript: links
  dimensions: text(120),
  finish: text(120),
};
export const ItemName = text(160).min(1);
export const ItemDescription = text(2000);

// Fields only some types have. Strict, so a product field sent for a work package is an error, not silently dropped.
export const ProductDetails = z.strictObject({
  brand: productFields.brand.default(""),
  sku: productFields.sku.default(""),
  url: productFields.url.default(""),
  dimensions: productFields.dimensions.default(""),
  finish: productFields.finish.default(""),
});
export const WorkDetails = z.strictObject({
  trade: text(80).default(""),
  contractor: text(120).default(""),
});
export const NoDetails = z.strictObject({});
/** The details schema for each type; the API checks an edit's details against the item's stored type. */
export const DETAILS_BY_TYPE = { product: ProductDetails, work: WorkDetails, service: NoDetails, allowance: NoDetails } as const;

export const Spec = z.object({ label: text(60).min(1), value: text(200) });
export type Spec = z.infer<typeof Spec>;
export const Specs = z.array(Spec).max(50);

/** One room's share of an item. `areaId` null means "no room". */
export const PlacementInput = z.object({ areaId: z.uuid().nullable(), quantity: Quantity });
export type PlacementInput = z.infer<typeof PlacementInput>;
export const Placements = z.array(PlacementInput).min(1).max(100)
  .refine((list) => new Set(list.map((placement) => placement.areaId)).size === list.length, "Each room can appear only once.");

const common = {
  name: ItemName,
  description: ItemDescription.default(""),
  unit: Unit.default("ea"),
  placements: Placements.default([{ areaId: null, quantity: 1 }]),
  specs: Specs.default([]),
};

/**
 * POST /api/projects/:projectId/items. Products and work packages have a unit cost; leave the price
 * out and the project's default markup sets it. Service fees and allowances have a client price only.
 */
export const CreateItem = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("product"), ...common, unitCost: Cents.nullable().default(null), unitPrice: Cents.nullable().optional(), details: ProductDetails.default({ brand: "", sku: "", url: "", dimensions: "", finish: "" }) }),
  z.strictObject({ type: z.literal("work"), ...common, unitCost: Cents.nullable().default(null), unitPrice: Cents.nullable().optional(), details: WorkDetails.default({ trade: "", contractor: "" }) }),
  z.strictObject({ type: z.literal("service"), ...common, unitPrice: Cents.nullable().default(null), details: NoDetails.default({}) }),
  z.strictObject({ type: z.literal("allowance"), ...common, unitPrice: Cents.nullable().default(null), details: NoDetails.default({}) }),
]);
export type CreateItem = z.input<typeof CreateItem>;

/**
 * PATCH /api/items/:id: any of the fields, plus the version it was read at. The type can't change
 * (a different type is a new client decision, so a new item). Placements, specs and details each
 * replace the whole list or object: send all the details fields, not just the one that changed.
 */
export const UpdateItem = z.strictObject({
  name: ItemName,
  description: ItemDescription,
  unit: Unit,
  unitCost: Cents.nullable(),
  unitPrice: Cents.nullable(),
  placements: Placements,
  specs: Specs,
  details: z.record(z.string(), z.unknown()),
  version: RecordVersion,
}).partial().required({ version: true });
export type UpdateItem = z.input<typeof UpdateItem>;

/** An uploaded picture; the first one is the item's cover. `url` needs the same sign-in as the API. */
export const ItemImage = z.object({ id: z.uuid(), url: z.string() });
export type ItemImage = z.infer<typeof ItemImage>;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) => signature.every((byte, i) => bytes[offset + i] === byte);

/**
 * What an image file really is, from its first 12 bytes; the type a browser declares goes by the file name.
 * The API refuses anything else, and the web app checks first so a renamed file never gets as far as an upload.
 */
export function imageTypeOf(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const ImageParams = z.object({ id: z.uuid(), imageId: z.uuid() });

export const Placement = z.object({
  areaId: z.uuid().nullable(),
  areaName: z.string().nullable(),
  quantity: z.number(),
  /** This room's share of the line total, split so the rooms add up to it exactly; null without a price. */
  amount: z.number().int().nullable(),
});

const itemBase = {
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string(),
  description: z.string(),
  unit: Unit,
  unitCost: z.number().int().nullable(),
  unitPrice: z.number().int().nullable(),
  /** Implied by cost and price; basis points. */
  markupBps: z.number().int().nullable(),
  /** The sum of the rooms' quantities. */
  quantity: z.number(),
  placements: z.array(Placement),
  /** Client price × quantity; null without a price. */
  lineTotal: z.number().int().nullable(),
  /** Unit cost × quantity; null without a cost. */
  costTotal: z.number().int().nullable(),
  /** Line total − cost total for goods with both; the whole line for a service fee; null otherwise. */
  profit: z.number().int().nullable(),
  specs: z.array(Spec),
  /** Cover first. */
  images: z.array(ItemImage),
  removedAt: z.iso.datetime().nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};

export const Item = z.discriminatedUnion("type", [
  z.object({ ...itemBase, type: z.literal("product"), details: ProductDetails }),
  z.object({ ...itemBase, type: z.literal("work"), details: WorkDetails }),
  z.object({ ...itemBase, type: z.literal("service"), details: NoDetails }),
  z.object({ ...itemBase, type: z.literal("allowance"), details: NoDetails }),
]);
export type Item = z.infer<typeof Item>;

/** Totals over a project's items that aren't removed (see the pricing rules in the plan, decision 21). */
export const ItemSummary = z.object({
  count: z.number().int(),
  /** Items with no client price yet. */
  unpriced: z.number().int(),
  /** Products and work packages with a price but no cost: left out of cost and profit. */
  withoutCost: z.number().int(),
  clientTotal: z.number().int(),
  costTotal: z.number().int(),
  profit: z.number().int(),
});
export type ItemSummary = z.infer<typeof ItemSummary>;

/** GET /api/projects/:projectId/items: a whole project at once (it is grouped and totalled as a whole). */
export const ItemList = z.object({ items: z.array(Item), summary: ItemSummary });
export type ItemList = z.infer<typeof ItemList>;

export const ListItemsQuery = z.object({ removed: z.stringbool().default(false) });

export const Area = z.object({ id: z.uuid(), name: z.string() });
export type Area = z.infer<typeof Area>;
export const AreaInput = z.object({ name: text(60).min(1) });
export type AreaInput = z.infer<typeof AreaInput>;

export const ProjectScopedParams = z.object({ projectId: z.uuid() });
export const IdParams = z.object({ id: z.uuid() });
