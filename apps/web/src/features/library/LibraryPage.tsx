import { useState } from "react";
import { useSearchParams } from "react-router";
import { Globe, Library, Package, Plus, Search } from "lucide-react";
import { CATEGORIES, CATEGORY_ORDER, categoryPath, subcategoriesOf, type Category, type LibraryProduct } from "@setti/contracts";
import { WebPageDialog } from "../../shared/fields/WebPageDialog";
import { useDebounced } from "../../shared/useDebounced";
import { Button, Card, EmptyState, Input, Menu, PageHeader, Select, Tabs } from "../../shared/ui";
import { filesFrom, useExtractProduct, useLibrary, useSetArchived, type LibraryOptions } from "./api";
import { draftFromPage } from "./draft";
import { ProductDialog, type Prefill } from "./ProductDialog";

type Tab = "all" | "archived";

/** One select for the filter: a whole category ("lighting") or one of its subcategories ("lighting/pendants"). */
const filterFrom = (value: string): Pick<LibraryOptions, "category" | "subcategory"> => {
  const [category, subcategory] = value.split("/");
  return { category: (category || undefined) as Category | undefined, subcategory: subcategory || undefined };
};

/** The studio's own catalogue of products it specifies again and again. No prices: those belong to each project. */
export function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "archived" ? "archived" : "all";
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<LibraryOptions["sort"]>("recent");
  const [editing, setEditing] = useState<{ product?: LibraryProduct; prefill?: Prefill } | null>(null);
  const [readingPage, setReadingPage] = useState(false);
  const extract = useExtractProduct();
  const query = useDebounced(search.trim());
  const library = useLibrary({ archived: tab === "archived", search: query, sort, ...filterFrom(filter) });
  const setArchived = useSetArchived();
  // Offset paging repeats a row when another tab adds a product between pages; show each product once.
  const products = [...new Map((library.data?.pages.flatMap((page) => page.items) ?? []).map((product) => [product.id, product])).values()];

  const newProduct = (
    <Button variant="primary" onClick={() => setEditing({})}>
      <Plus size={16} />
      New product
    </Button>
  );
  const fromWebPage = (
    <Button onClick={() => {
      extract.reset();
      setReadingPage(true);
    }}>
      <Globe size={16} />
      Add from a web page
    </Button>
  );

  return (
    <>
      <PageHeader title="Library" subtitle="Products you use again and again. Add them to any project, then price them there." actions={<div className="flex flex-wrap gap-2">{fromWebPage}{newProduct}</div>} />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs<Tab>
          value={tab}
          onChange={(next) => setParams(next === "archived" ? { tab: next } : {})}
          items={[{ value: "all", label: "All" }, { value: "archived", label: "Archived" }]}
        />
        <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto">
          <div className="relative min-w-40 flex-1 lg:w-52 lg:flex-none">
            <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
            <Input type="search" maxLength={120} aria-label="Search the library" placeholder="Name, brand or SKU" value={search} onChange={(event) => setSearch(event.target.value)} className="pl-8" />
          </div>
          <div className="w-40 shrink-0">
            <Select aria-label="Category" value={filter} onChange={(event) => setFilter(event.target.value)}>
              <option value="">All categories</option>
              {CATEGORY_ORDER.map((category) => (
                <optgroup key={category} label={CATEGORIES[category].label}>
                  <option value={category}>All {CATEGORIES[category].label.toLowerCase()}</option>
                  {subcategoriesOf(category).map(([key, label]) => <option key={key} value={`${category}/${key}`}>{label}</option>)}
                </optgroup>
              ))}
            </Select>
          </div>
          <div className="w-36 shrink-0">
            <Select aria-label="Sort by" value={sort} onChange={(event) => setSort(event.target.value as LibraryOptions["sort"])}>
              <option value="recent">Last updated</option>
              <option value="name">Name</option>
            </Select>
          </div>
        </div>
      </div>

      {setArchived.error && <p role="alert" className="mb-3 text-[13px] text-danger">{setArchived.error.message}</p>}
      {library.error ? (
        <p className="text-danger">{library.error.message}</p>
      ) : library.isPending ? null : products.length === 0 ? (
        <Card>
          {query || filter ? (
            <EmptyState icon={<Search size={28} />} title="No products match" text="Try another name, brand or SKU, or a different category." />
          ) : tab === "archived" ? (
            <EmptyState icon={<Library size={28} />} title="No archived products" text="Archive products you no longer use. You can restore them anytime." />
          ) : (
            <EmptyState icon={<Library size={28} />} title="Your library is empty" text="Save the products you specify often, with their details and pictures, and add them to any project in a click." action={newProduct} />
          )}
        </Card>
      ) : (
        <>
          <Card>
            <ul className="divide-y divide-line">
              {products.map((product) => (
                <ProductRow key={product.id} product={product} onOpen={() => setEditing({ product })}
                  onArchive={(archived) => setArchived.mutate({ id: product.id, archived })} />
              ))}
            </ul>
          </Card>
          {library.hasNextPage && (
            <div className="mt-3 flex justify-center">
              <Button variant="ghost" size="sm" disabled={library.isFetchingNextPage} onClick={() => library.fetchNextPage()}>Show more</Button>
            </div>
          )}
        </>
      )}

      {readingPage && (
        <WebPageDialog reading={extract.isPending} error={extract.error?.message ?? null} onClose={() => setReadingPage(false)}
          onRead={(url) => extract.mutateAsync(url).then((page) => {
            setReadingPage(false);
            setEditing({ prefill: { draft: draftFromPage(page), files: filesFrom(page), note: `Read from ${new URL(page.url).hostname}. Check every field against the page before adding it.` } });
          }, () => undefined)} />
      )}
      {editing && <ProductDialog product={editing.product} prefill={editing.prefill} onClose={() => setEditing(null)} />}
    </>
  );
}

function ProductRow({ product, onOpen, onArchive }: { product: LibraryProduct; onOpen: () => void; onArchive: (archived: boolean) => void }) {
  const archived = product.archivedAt !== null;
  const cover = product.images[0];
  // The category before the SKU, so a long SKU is what gets cut off on a narrow screen.
  const details = [product.brand, categoryPath(product.category, product.subcategory), product.sku].filter(Boolean);
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        {cover
          ? <img src={cover.url} alt="" className="h-12 w-12 shrink-0 rounded-ui border border-line bg-canvas object-cover" />
          : <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-ui border border-line bg-canvas text-muted"><Package size={18} /></span>}
        <span className="min-w-0">
          <span className="block truncate font-medium">{product.name}</span>
          <span className="mt-0.5 block truncate text-[13px] text-muted">{details.join(" · ")}</span>
        </span>
      </button>
      <Menu
        label={`Actions for ${product.name}`}
        items={[
          { label: "Edit", onSelect: onOpen },
          { label: archived ? "Restore" : "Archive", onSelect: () => onArchive(!archived) },
        ]}
      />
    </li>
  );
}
