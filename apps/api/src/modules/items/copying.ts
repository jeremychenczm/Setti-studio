import type { z } from "zod";
import type { AddFromLibrary, Item, LibraryProduct, ProductDetails, SaveToLibrary } from "@setti/contracts";
import { badRequest } from "../../shared/errors.js";
import { createProduct, getProduct, productImageFiles } from "../library/index.js";
import { imageFilesOf } from "./images.js";
import { createItem, getItem } from "./service.js";

/*
 * Copying between the studio's library and a project (decision 30). Each side gets its own copy of the
 * details, specs and picture files, so editing either one later never changes the other. Prices stay
 * with the project: an item from the library starts unpriced.
 */

export async function addFromLibrary(studioId: string, projectId: string, { productId, placements }: z.output<typeof AddFromLibrary>): Promise<Item> {
  const product = await getProduct(studioId, productId); // 404 unless it is this studio's product
  if (product.archivedAt) throw badRequest("This product is archived. Restore it in the library first.");
  const { brand, sku, url, dimensions, finish } = product;
  // createItem checks the project and rooms before it copies a single file.
  return createItem(studioId, projectId, {
    type: "product", name: product.name, description: product.description, unit: product.unit, placements, specs: product.specs,
    unitCost: null, unitPrice: null, details: { brand, sku, url, dimensions, finish },
  }, await productImageFiles(studioId, productId));
}

export async function saveToLibrary(studioId: string, itemId: string, { category, subcategory }: z.output<typeof SaveToLibrary>): Promise<LibraryProduct> {
  const item = await getItem(studioId, itemId);
  if (item.type !== "product") throw badRequest("Only products can be saved to the library.");
  const details = item.details as z.output<typeof ProductDetails>;
  return createProduct(studioId, {
    name: item.name, description: item.description, unit: item.unit, brand: details.brand, sku: details.sku, url: details.url,
    dimensions: details.dimensions, finish: details.finish, category, subcategory, specs: item.specs,
  }, (await imageFilesOf(studioId, [itemId])).get(itemId) ?? []);
}
