import { z } from "zod";
import { page, PageQuery, RecordVersion } from "./common.js";
import { IMAGE_TYPES, ItemDescription, ItemImage, ItemName, Placements, productFields, Specs, Unit } from "./items.js";

/**
 * The library's two-level categories (decision 32). Keys are stored; labels are shown. Renaming or
 * removing a key needs a data migration: stored products must keep a category from this table.
 */
export const CATEGORIES = {
  furniture: { label: "Furniture", subcategories: { seating: "Seating", tables: "Tables", storage: "Storage", beds: "Beds", outdoor: "Outdoor" } },
  lighting: { label: "Lighting", subcategories: { pendants: "Pendants", wall: "Wall", "table-floor": "Table & floor", ceiling: "Ceiling" } },
  textiles: { label: "Textiles", subcategories: { rugs: "Rugs", curtains: "Curtains", upholstery: "Upholstery", bedding: "Bedding", cushions: "Cushions" } },
  decor: { label: "Decor", subcategories: { art: "Art", mirrors: "Mirrors", accessories: "Accessories", plants: "Plants" } },
  "kitchen-bath": { label: "Kitchen & bath", subcategories: { taps: "Taps", sinks: "Sinks", sanitaryware: "Sanitaryware", hardware: "Hardware" } },
  finishes: { label: "Finishes", subcategories: { paint: "Paint", tiles: "Tiles", flooring: "Flooring", wallcovering: "Wallcovering", stone: "Stone" } },
  appliances: { label: "Appliances", subcategories: { kitchen: "Kitchen", laundry: "Laundry", climate: "Climate" } },
  other: { label: "Other", subcategories: { other: "Other" } },
} as const satisfies Record<string, { label: string; subcategories: Record<string, string> }>;

export type Category = keyof typeof CATEGORIES;
export const Category = z.enum(Object.keys(CATEGORIES) as [Category, ...Category[]]);
export const Subcategory = z.string().min(1).max(40);

export const CATEGORY_ORDER = Object.keys(CATEGORIES) as Category[];

/** A category's subcategories as [key, label] pairs, in table order. */
export const subcategoriesOf = (category: Category) => Object.entries(CATEGORIES[category].subcategories) as Array<[string, string]>;

/** True when the subcategory belongs to the category. */
export const isCategoryPair = (category: string, subcategory: string) =>
  Object.hasOwn(CATEGORIES, category) && Object.hasOwn(CATEGORIES[category as Category].subcategories, subcategory);

/** "Lighting › Pendants" */
export const categoryPath = (category: Category, subcategory: string) =>
  `${CATEGORIES[category].label} › ${(CATEGORIES[category].subcategories as Record<string, string>)[subcategory] ?? subcategory}`;

const fields = {
  name: ItemName,
  description: ItemDescription,
  unit: Unit,
  ...productFields,
  category: Category,
  subcategory: Subcategory,
  specs: Specs,
};

/** A product in the studio's library: what it is, not what it costs (decision 30). */
export const LibraryProduct = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string(),
  unit: Unit,
  brand: z.string(),
  sku: z.string(),
  url: z.string(),
  dimensions: z.string(),
  finish: z.string(),
  category: Category,
  subcategory: z.string(),
  specs: Specs,
  /** Cover first. */
  images: z.array(ItemImage),
  archivedAt: z.iso.datetime().nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type LibraryProduct = z.infer<typeof LibraryProduct>;

const PAIR = { message: "That subcategory isn't in the category.", path: ["subcategory"] };

/** POST /api/library */
export const CreateLibraryProduct = z.strictObject({
  name: fields.name,
  description: fields.description.default(""),
  unit: fields.unit.default("ea"),
  brand: fields.brand.default(""),
  sku: fields.sku.default(""),
  url: fields.url.default(""),
  dimensions: fields.dimensions.default(""),
  finish: fields.finish.default(""),
  category: fields.category,
  subcategory: fields.subcategory,
  specs: fields.specs.default([]),
}).refine((input) => isCategoryPair(input.category, input.subcategory), PAIR);
export type CreateLibraryProduct = z.input<typeof CreateLibraryProduct>;

/** PATCH /api/library/:id: any fields plus the version it was read at; category and subcategory change together. */
export const UpdateLibraryProduct = z.strictObject({ ...fields, version: RecordVersion })
  .partial().required({ version: true })
  .refine((input) => (input.category === undefined) === (input.subcategory === undefined), { message: "Send the category and subcategory together.", path: ["subcategory"] })
  .refine((input) => input.category === undefined || input.subcategory === undefined || isCategoryPair(input.category, input.subcategory), PAIR);
export type UpdateLibraryProduct = z.input<typeof UpdateLibraryProduct>;

/** GET /api/library */
export const ListLibraryQuery = PageQuery.extend({
  search: z.string().trim().max(120).optional(),
  category: Category.optional(),
  subcategory: Subcategory.optional(),
  sort: z.enum(["recent", "name"]).default("recent"),
  archived: z.stringbool().default(false),
});
export type ListLibraryQuery = z.input<typeof ListLibraryQuery>;

export const LibraryPage = page(LibraryProduct);
export type LibraryPage = z.infer<typeof LibraryPage>;

/** POST /api/projects/:projectId/items/from-library: the product becomes a product item with no price yet. */
export const AddFromLibrary = z.strictObject({
  productId: z.uuid(),
  placements: Placements.default([{ areaId: null, quantity: 1 }]),
});
export type AddFromLibrary = z.input<typeof AddFromLibrary>;

/** POST /api/items/:id/save-to-library: a product item's details, specs and pictures become a library product. */
export const SaveToLibrary = z.strictObject({ category: Category, subcategory: Subcategory })
  .refine((input) => isCategoryPair(input.category, input.subcategory), PAIR);
export type SaveToLibrary = z.input<typeof SaveToLibrary>;

/** Pages a studio may read with "Add from a web page" in 24 hours. */
export const EXTRACT_DAILY_LIMIT = 50;

/** POST /api/library/extract: a supplier's product page to read. */
export const ExtractProduct = z.strictObject({ url: z.string().trim().max(2000).pipe(z.httpUrl()) });
export type ExtractProduct = z.input<typeof ExtractProduct>;

/**
 * What was read from the page, every value checked against it. Nothing is saved: the designer reviews
 * it in the product or item form, saves, and the form uploads the pictures (base64 here).
 */
export const ExtractedProduct = z.object({
  url: z.string(),
  name: z.string(),
  brand: z.string(),
  sku: z.string(),
  dimensions: z.string(),
  finish: z.string(),
  description: z.string(),
  specs: Specs,
  category: Category.nullable(),
  subcategory: z.string(),
  images: z.array(z.object({ contentType: z.enum(IMAGE_TYPES), data: z.string() /* base64 */ })),
});
export type ExtractedProduct = z.infer<typeof ExtractedProduct>;
