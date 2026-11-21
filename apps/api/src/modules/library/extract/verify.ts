import { CATEGORIES, isCategoryPair, type Category, type Spec } from "@setti/contracts";
import type { ModelDraft } from "./claude.js";
import type { Page } from "./page.js";

/**
 * Keeps only what the page itself says ("no fake AI"). The page is a list of blocks (a paragraph, a
 * table cell, a meta tag, a value in the structured data) and every check stays inside one block:
 * - text must appear as whole words ("Ton" isn't in "cotton"; "Black Oak" isn't two list items);
 * - a description sentence must start a sentence on the page (so "Not dimmable." can't become "Dimmable.");
 * - a size or spec value worded differently must have each of its numbers, with their units, in one block;
 * - a spec's label and value must sit in the same block or neighbouring ones (a table row);
 * - a short brand or SKU must match the structured data, or appear as a whole word.
 * Anything else is dropped, never repaired. Then lengths are cut to fit the library's fields.
 */

const normalize = (text: string) =>
  text.normalize("NFKC").toLowerCase()
    .replace(/[‘’`´]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/×/g, "x")
    .replace(/\s+/g, " ").trim();

/** Every string inside the structured data, in order (so a property's name and value are neighbours). */
function strings(node: unknown, found: string[] = []): string[] {
  if (typeof node === "string" || typeof node === "number") found.push(String(node));
  else if (Array.isArray(node)) node.forEach((child) => strings(child, found));
  else if (node && typeof node === "object") Object.values(node).forEach((child) => strings(child, found));
  return found;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const WORD = /[\p{L}\p{N}]/u;
/** `wanted` as whole words: no letter or digit may touch it on a side where it starts or ends with one. */
const wholeWords = (wanted: string, flags = "u") =>
  new RegExp(`${WORD.test(wanted[0]!) ? "(?<![\\p{L}\\p{N}])" : ""}${escape(wanted)}${WORD.test(wanted.at(-1)!) ? "(?![\\p{L}\\p{N}])" : ""}`, flags);
const NUMBER = /(\d+(?:[.,]\d+)*)\s*(mm|cm|m|in|inch|inches|ft|kg|g|lbs|lb|oz|w|v|lm|ml|cl|l|%|°|")?(?![a-z])/gi;

/** A test for one value against a block, compiled once. */
type Matcher = (block: string) => boolean;

function textMatcher(value: string): Matcher {
  const wanted = normalize(value);
  if (wanted === "") return () => false;
  const pattern = wholeWords(wanted);
  return (block) => block.includes(wanted) && pattern.test(block);
}

/** Each number in the value (with its unit, when it has one) appears in the block as written. */
function numbersMatcher(value: string): Matcher {
  const numbers = [...normalize(value).matchAll(NUMBER)]
    .map(([, number, unit]) => new RegExp(`(?<![\\d.,])${escape(number!)}${unit ? `\\s*${escape(unit)}` : ""}(?![\\d])`));
  if (numbers.length === 0) return () => false;
  return (block) => numbers.every((pattern) => pattern.test(block));
}

function measuredMatcher(value: string): Matcher {
  const text = textMatcher(value);
  const numbers = numbersMatcher(value);
  return (block) => text(block) || numbers(block);
}

export function verifier(page: Page) {
  const blocks = [page.title, ...page.blocks, ...Object.values(page.meta), ...strings(page.products)].map(normalize).filter(Boolean);
  const anywhere = (matches: Matcher) => blocks.some(matches);

  const text = (value: string) => (anywhere(textMatcher(value)) ? value.trim() : "");
  const measured = (value: string) => (anywhere(measuredMatcher(value)) ? value.trim() : "");
  /** A label and its value in the same block or the next one (a table row, a JSON-LD name/value pair). */
  const spec = (label: string, value: string) => {
    const isLabel = textMatcher(label);
    const isValue = measuredMatcher(value);
    return blocks.some((block, index) => isLabel(block) && (isValue(block) || (index + 1 < blocks.length && isValue(blocks[index + 1]!))));
  };
  /** A sentence counts only where the page starts a sentence with it. */
  const sentence = (value: string) => {
    const wanted = normalize(value);
    if (wanted === "") return false;
    const pattern = new RegExp(`(?:^|[.!?:;]\\s)${escape(wanted)}(?=$|\\s)`, "u");
    return anywhere((block) => block.includes(wanted) && pattern.test(block));
  };
  return { text, measured, spec, sentence };
}

/** Cuts at a word boundary so a long value still reads cleanly. */
export function cut(value: string, max: number) {
  if (value.length <= max) return value;
  const head = value.slice(0, max + 1);
  const space = head.lastIndexOf(" ");
  return (space > max * 0.6 ? head.slice(0, space) : value.slice(0, max)).trim();
}

/** The sentences of the description that the page itself says, up to the field's 2,000 characters. */
function description(value: string, sentence: (text: string) => boolean) {
  const kept = value.trim().split(/(?<=[.!?])\s+/).filter(sentence);
  let result = "";
  for (const part of kept) {
    if ((result ? result.length + 1 : 0) + part.length > 2000) break;
    result = result ? `${result} ${part}` : part;
  }
  return result || cut(kept[0] ?? "", 2000);
}

/** Values the shop's own structured data gives for a field (brand name, SKU and part numbers). */
function structured(page: Page, read: (product: Record<string, unknown>) => unknown) {
  return page.products.flatMap((product) => strings(read(product as Record<string, unknown>))).map(normalize);
}

export interface VerifiedDraft {
  name: string;
  brand: string;
  sku: string;
  dimensions: string;
  finish: string;
  description: string;
  specs: Spec[];
  category: Category | null;
  subcategory: string;
  /** Picture addresses the page really has, the model's picks in its order. */
  imageUrls: string[];
}

export function verifyDraft(draft: ModelDraft, page: Page, pageUrl: string): VerifiedDraft {
  const check = verifier(page);
  const structuredName = page.products.map((product) => (product as Record<string, unknown>).name).find((name): name is string => typeof name === "string");
  const brands = structured(page, (product) => (product.brand as Record<string, unknown> | undefined)?.name ?? product.brand);
  const skus = structured(page, (product) => [product.sku, product.mpn, product.gtin, product.gtin13, product.gtin12, product.gtin8]);
  // Short codes and names match too much by accident: below these lengths only the structured data counts.
  const brand = brands.includes(normalize(draft.brand)) ? draft.brand.trim() : draft.brand.trim().length >= 3 ? check.text(draft.brand) : "";
  const sku = skus.includes(normalize(draft.sku)) ? draft.sku.trim() : draft.sku.trim().length >= 4 ? check.text(draft.sku) : "";
  const specs = draft.specs
    .filter((entry) => check.spec(entry.label, entry.value))
    .map((entry) => ({ label: cut(entry.label.trim(), 60), value: cut(entry.value.trim(), 200) }))
    .filter((entry) => entry.label !== "" && entry.value !== "")
    .slice(0, 50);
  const category = Object.hasOwn(CATEGORIES, draft.category) ? (draft.category as Category) : null;
  const pictures = new Set(page.images);
  const imageUrls = draft.imageUrls.flatMap((address) => {
    try {
      const url = new URL(address, pageUrl).href;
      return pictures.has(url) ? [url] : [];
    } catch {
      return [];
    }
  });
  return {
    name: cut(check.text(draft.name) || structuredName?.trim() || "", 160),
    brand: cut(brand, 120),
    sku: cut(sku, 80),
    dimensions: cut(check.measured(draft.dimensions), 120),
    finish: cut(check.text(draft.finish), 120),
    description: description(draft.description, check.sentence),
    specs,
    category,
    subcategory: category && isCategoryPair(category, draft.subcategory) ? draft.subcategory : "",
    imageUrls: [...new Set(imageUrls)],
  };
}
