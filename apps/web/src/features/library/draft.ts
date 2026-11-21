import type { Category, CreateLibraryProduct, ExtractedProduct, LibraryProduct, Spec, Unit, UpdateLibraryProduct } from "@setti/contracts";

/** What the product dialog edits. Category starts empty on a new product so the designer picks one. */
export interface ProductDraft {
  name: string;
  description: string;
  unit: Unit;
  brand: string;
  sku: string;
  url: string;
  dimensions: string;
  finish: string;
  category: Category | "";
  subcategory: string;
  specs: Spec[];
}

export const TEXT_FIELDS = [
  { key: "brand", label: "Brand", max: 120 },
  { key: "sku", label: "SKU", max: 80 },
  { key: "url", label: "Product page", type: "url" },
  { key: "dimensions", label: "Dimensions", max: 120 },
  { key: "finish", label: "Finish", max: 120 },
] as const;

const COMPARED = ["name", "description", "brand", "sku", "url", "dimensions", "finish"] as const;

export const newDraft = (): ProductDraft => ({
  name: "", description: "", unit: "ea", brand: "", sku: "", url: "", dimensions: "", finish: "", category: "", subcategory: "", specs: [],
});

export const draftFrom = (product: LibraryProduct): ProductDraft => ({
  name: product.name, description: product.description, unit: product.unit, brand: product.brand, sku: product.sku, url: product.url,
  dimensions: product.dimensions, finish: product.finish, category: product.category, subcategory: product.subcategory, specs: product.specs,
});

/** A draft from what a product page said (already checked against the page by the server). */
export const draftFromPage = (page: ExtractedProduct): ProductDraft => ({
  ...newDraft(), name: page.name, description: page.description, brand: page.brand, sku: page.sku, url: page.url,
  dimensions: page.dimensions, finish: page.finish, category: page.category ?? "", subcategory: page.subcategory, specs: page.specs,
});

const specsOf = (draft: ProductDraft) => draft.specs.filter((spec) => spec.label.trim() !== "");

/** Only called once the form has a category (the select is required). */
export function createBody(draft: ProductDraft): CreateLibraryProduct {
  return { ...draft, category: draft.category as Category, specs: specsOf(draft) };
}

/** Only what changed since the dialog opened, so a save never overwrites someone else's edit to another field. */
export function changesFrom(draft: ProductDraft, opened: LibraryProduct): Omit<UpdateLibraryProduct, "version"> {
  const changes: Omit<UpdateLibraryProduct, "version"> = {};
  for (const key of COMPARED) if (draft[key].trim() !== opened[key]) changes[key] = draft[key];
  if (draft.unit !== opened.unit) changes.unit = draft.unit;
  // The pair always moves together.
  if (draft.category !== opened.category || draft.subcategory !== opened.subcategory) {
    changes.category = draft.category as Category;
    changes.subcategory = draft.subcategory;
  }
  if (JSON.stringify(specsOf(draft)) !== JSON.stringify(opened.specs)) changes.specs = specsOf(draft);
  return changes;
}
