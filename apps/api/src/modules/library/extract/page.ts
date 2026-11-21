/**
 * What a product page says, read without a browser or an HTML library: the structured product data
 * shops publish for search engines (JSON-LD), the meta tags, the title, the visible text, and the
 * picture addresses. One forward scan with indexOf, so even a hostile page costs time in proportion
 * to its size (regexes over the whole document can take minutes on a crafted page).
 */

export interface Page {
  title: string;
  /** JSON-LD objects of type Product (or ProductGroup), as published. */
  products: unknown[];
  /** Open Graph and similar meta tags, by property name. */
  meta: Record<string, string>;
  /** The visible text as blocks (a paragraph, a cell, a list item), in page order. */
  blocks: string[];
  /** Absolute addresses of pictures, the product's own first (structured data, og:image, then likely matches). */
  images: string[];
}

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", times: "×", deg: "°", frac12: "½", frac14: "¼", frac34: "¾",
  ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", reg: "®", trade: "™", copy: "©", euro: "€", pound: "£",
};

export const decodeEntities = (text: string) =>
  text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1]?.toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[entity.toLowerCase()] ?? whole;
  });

const MAX_TAG = 4096; // a longer tag is junk, not a product detail

/** The attributes of one tag (at most MAX_TAG characters), lower-cased names. */
function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of tag.slice(0, MAX_TAG).matchAll(/([\w:-]{1,64})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    found[match[1]!.toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return found;
}

/** Products in a JSON-LD document, wherever they sit (top level, arrays, @graph). */
function productsIn(node: unknown, found: unknown[] = []): unknown[] {
  if (Array.isArray(node)) node.forEach((child) => productsIn(child, found));
  else if (node && typeof node === "object") {
    const record = node as Record<string, unknown>;
    const types = ([] as unknown[]).concat(record["@type"] ?? []);
    if (types.some((type) => type === "Product" || type === "ProductGroup")) found.push(record);
    if (record["@graph"]) productsIn(record["@graph"], found);
  }
  return found;
}

/** Picture addresses inside a product's JSON-LD `image` (a string, a list, or ImageObjects). */
function imagesIn(value: unknown, byId: Map<string, unknown>, depth = 0): string[] {
  if (typeof value === "string") return [value];
  if (depth > 3) return [];
  if (Array.isArray(value)) return value.flatMap((entry) => imagesIn(entry, byId, depth + 1));
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    // A reference to an ImageObject defined elsewhere in the page's structured data.
    if (typeof record["@id"] === "string" && record.url === undefined && record.contentUrl === undefined) return imagesIn(byId.get(record["@id"]), byId, depth + 1);
    return imagesIn(record.contentUrl ?? record.url, byId, depth + 1);
  }
  return [];
}

/** Everything in a JSON-LD document that has an @id, so references to it can be followed. */
function collectIds(node: unknown, byId: Map<string, unknown>, depth = 0) {
  if (depth > 20) return;
  if (Array.isArray(node)) node.forEach((child) => collectIds(child, byId, depth + 1));
  else if (node && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (typeof record["@id"] === "string" && (record.url !== undefined || record.contentUrl !== undefined)) byId.set(record["@id"], record);
    Object.values(record).forEach((child) => collectIds(child, byId, depth + 1));
  }
}

/** The widest picture a srcset offers ("a.jpg 400w, b.jpg 800w" gives b.jpg). */
function widest(srcset: string | undefined) {
  let best: { url: string; width: number } | undefined;
  for (const [, url, width] of (srcset ?? "").matchAll(/(\S+)\s+(\d+)w/g)) {
    const entry = { url: url!.replace(/^,/, ""), width: Number(width) };
    if (!best || entry.width > best.width) best = entry;
  }
  return best?.url;
}

const absolute = (address: string, base: string) => {
  if (address.length > 2000) return null;
  try {
    const url = new URL(address.trim(), base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};

/** Elements whose content isn't visible product text; the scan skips to their closing tag. */
const SKIPPED = new Set(["script", "style", "noscript", "svg", "template", "iframe", "nav", "footer", "select"]);
/** Elements that end a block of text. */
const BLOCKS = new Set(["p", "div", "li", "tr", "td", "th", "dd", "dt", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "table", "ul", "ol", "figcaption", "label", "button", "br", "header", "main", "aside"]);
/** Pictures that are never the product. */
const NOT_PRODUCT = /logo|icon|sprite|flag|badge|payment|avatar|pixel|placeholder|spinner|loader|\.svg(\?|$)|\.gif(\?|$)/i;

const clean = (text: string) => decodeEntities(text).replace(/[\s ]+/g, " ").trim();

export function readPage(html: string, base: string): Page {
  const lower = html.toLowerCase();
  const products: unknown[] = [];
  const meta: Record<string, string> = {};
  const pictures: Array<{ src: string; alt: string }> = [];
  const ids = new Map<string, unknown>();
  const blocks: string[] = [];
  let title = "";
  let text = "";
  const endBlock = () => {
    const block = clean(text);
    if (block) blocks.push(block);
    text = "";
  };

  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      text += html.slice(at);
      break;
    }
    text += html.slice(at, open);
    if (lower.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      if (end === -1) break; // an unclosed comment hides the rest, as in a browser
      at = end + 3;
      continue;
    }
    const close = html.indexOf(">", open + 1);
    if (close === -1) break;
    const tag = html.slice(open, close + 1);
    const name = /^<\/?([a-z][a-z0-9-]*)/i.exec(tag)?.[1]?.toLowerCase() ?? "";
    at = close + 1;
    if (!name || tag[1] === "/") {
      if (BLOCKS.has(name)) endBlock();
      continue;
    }

    if (name === "script" || name === "title" || SKIPPED.has(name)) {
      // Raw content up to the closing tag; an element that never closes ends the scan.
      const end = lower.indexOf(`</${name}`, at);
      const content = html.slice(at, end === -1 ? html.length : end);
      if (name === "title" && !title) title = clean(content).slice(0, 300);
      if (name === "script" && /application\/ld\+json/i.test(tag)) {
        try {
          const document = JSON.parse(content.trim());
          productsIn(document, products);
          collectIds(document, ids);
        } catch {
          // a shop's broken JSON-LD is just ignored
        }
      }
      if (end === -1) break;
      at = lower.indexOf(">", end) + 1 || html.length;
      if (SKIPPED.has(name)) endBlock();
      continue;
    }

    if (name === "meta") {
      const { property, name: metaName, content } = attributes(tag);
      const key = (property ?? metaName ?? "").toLowerCase();
      if (key && content && (key.startsWith("og:") || key.startsWith("product:") || key === "description") && Object.keys(meta).length < 30) {
        meta[key] ??= clean(content).slice(0, 1000);
      }
    } else if (name === "img") {
      const found = attributes(tag);
      // Shops lazy-load their galleries: the real picture is often only in data-srcset.
      const src = widest(found.srcset) ?? widest(found["data-srcset"]) ?? found["data-src"] ?? found.src ?? "";
      if (src && !src.startsWith("data:")) pictures.push({ src, alt: found.alt ?? "" });
    }
    if (BLOCKS.has(name)) endBlock();
  }
  endBlock();

  // The product's own pictures first: structured data, og:image, then page pictures that look like the
  // product (alt text or file name sharing words with its name), never logos, icons or tracking pixels.
  const productName = String((products[0] as Record<string, unknown> | undefined)?.name ?? meta["og:title"] ?? title).toLowerCase();
  const words = productName.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);
  // A file name naming the product counts double: some themes copy the product's title into every alt text.
  const score = ({ src, alt }: { src: string; alt: string }) => {
    const file = src.toLowerCase().split("?")[0]!.split("/").pop() ?? "";
    return words.reduce((sum, word) => sum + (file.includes(word) ? 2 : 0) + (alt.toLowerCase().includes(word) ? 1 : 0), 0);
  };
  const ranked = pictures.map((picture, index) => ({ picture, index, score: score(picture) }))
    .sort((a, b) => b.score - a.score || a.index - b.index).map(({ picture }) => picture.src);
  const candidates = [...products.flatMap((product) => imagesIn((product as Record<string, unknown>).image, ids)), ...(meta["og:image"] ? [meta["og:image"]] : []), ...ranked];
  const seen = new Set<string>();
  const images = candidates.flatMap((address) => {
    const url = absolute(address, base);
    if (!url || NOT_PRODUCT.test(url)) return [];
    const key = url.split("?")[0]!; // the same picture at another size is the same picture
    if (seen.has(key)) return [];
    seen.add(key);
    return [url];
  });

  return { title, products, meta, blocks, images };
}
