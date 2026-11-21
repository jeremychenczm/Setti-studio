import { useRef, useState } from "react";
import { Link } from "react-router";
import { Library, Package, Search } from "lucide-react";
import { categoryPath, type Category, type Item } from "@setti/contracts";
import { CategoryFields } from "../../shared/fields/CategoryFields";
import { useDebounced } from "../../shared/useDebounced";
import { Button, Dialog, EmptyState, Input } from "../../shared/ui";
import { useLibrary } from "../library/api";
import { useAddFromLibrary, useSaveToLibrary } from "./api";

/**
 * Pick a product from the studio's library; it's copied into the project at once (no price) and the
 * item editor opens on it, so rooms, quantity and price are set there like any other item.
 */
export function FromLibraryDialog({ projectId, onClose, onAdded }: { projectId: string; onClose: () => void; onAdded: (item: Item) => void }) {
  const [search, setSearch] = useState("");
  const query = useDebounced(search.trim());
  const library = useLibrary({ archived: false, search: query, sort: "recent" });
  const add = useAddFromLibrary(projectId);
  const busy = useRef(false);
  const [picked, setPicked] = useState<string | null>(null);
  const products = [...new Map((library.data?.pages.flatMap((page) => page.items) ?? []).map((product) => [product.id, product])).values()];

  const pick = (productId: string) => {
    if (busy.current) return;
    busy.current = true;
    setPicked(productId);
    add.mutate({ productId }, { onSuccess: onAdded, onSettled: () => (busy.current = false) });
  };

  return (
    <Dialog
      title="Add from library"
      onClose={() => !busy.current && onClose()}
      footer={
        <>
          {add.error && <p role="alert" className="mr-auto self-center text-[13px] text-danger">{add.error.message}</p>}
          <Button disabled={add.isPending} onClick={onClose}>Cancel</Button>
        </>
      }
    >
      <p className="mb-3 text-muted">Pick a product. It's copied into this project without a price; you set its rooms and price next.</p>
      <div className="sticky -top-4 z-10 -mx-5 mb-3 bg-surface px-5 pt-1 pb-2">
        <div className="relative">
        <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
        <Input type="search" autoFocus maxLength={120} aria-label="Search the library" placeholder="Name, brand or SKU" value={search} onChange={(event) => setSearch(event.target.value)} className="pl-8" />
        </div>
      </div>
      {library.error ? (
        <p className="text-danger">{library.error.message}</p>
      ) : library.isPending ? null : products.length === 0 ? (
        query ? (
          <EmptyState icon={<Search size={24} />} title="No products match" text="Try another name, brand or SKU." />
        ) : (
          <EmptyState icon={<Library size={24} />} title="Your library is empty" text="Save products from a project's items, or add them in the Library." action={<Link to="/library" className="text-[13px] underline">Open the library</Link>} />
        )
      ) : (
        <>
          <ul className="divide-y divide-line rounded-ui border border-line">
            {products.map((product) => (
              <li key={product.id}>
                <button type="button" disabled={add.isPending} onClick={() => pick(product.id)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-canvas disabled:opacity-60">
                  {product.images[0]
                    ? <img src={product.images[0].url} alt="" className="h-10 w-10 shrink-0 rounded-ui border border-line bg-canvas object-cover" />
                    : <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-ui border border-line bg-canvas text-muted"><Package size={16} /></span>}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{product.name}</span>
                    <span className="block truncate text-[13px] text-muted">{[product.brand, categoryPath(product.category, product.subcategory), product.sku].filter(Boolean).join(" · ")}</span>
                  </span>
                  {add.isPending && picked === product.id && <span className="shrink-0 text-[13px] text-muted">Adding…</span>}
                </button>
              </li>
            ))}
          </ul>
          {library.hasNextPage && (
            <div className="mt-2 flex justify-center">
              <Button variant="ghost" size="sm" disabled={library.isFetchingNextPage} onClick={() => library.fetchNextPage()}>Show more</Button>
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}

/** Copy a product item's details, specs and pictures into the library, under a category the designer picks. */
export function SaveToLibraryDialog({ item, onClose }: { item: Item; onClose: () => void }) {
  const [pick, setPick] = useState<{ category: Category | ""; subcategory: string }>({ category: "", subcategory: "" });
  const save = useSaveToLibrary();
  const busy = useRef(false);

  if (save.data) {
    return (
      <Dialog title="Saved to library" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
        <p>
          <span className="font-medium">{item.name}</span> is in your library under {categoryPath(save.data.category, save.data.subcategory)}.
          Editing it there won't change this project, and editing this item won't change the library.
        </p>
        <Link to="/library" className="mt-3 inline-block text-[13px] underline">Open the library</Link>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Save to library"
      onClose={() => !busy.current && onClose()}
      footer={
        <>
          {save.error && <p role="alert" className="mr-auto self-center text-[13px] text-danger">{save.error.message}</p>}
          <Button disabled={save.isPending} onClick={onClose}>Cancel</Button>
          <Button type="submit" form="save-to-library" variant="primary" disabled={save.isPending}>Save to library</Button>
        </>
      }
    >
      <form id="save-to-library" className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (busy.current) return;
        busy.current = true;
        save.mutate({ itemId: item.id, category: pick.category as Category, subcategory: pick.subcategory }, { onSettled: () => (busy.current = false) });
      }}>
        <p className="text-muted">Its details, specs and pictures are copied into your studio's library, without the price.</p>
        <CategoryFields category={pick.category} subcategory={pick.subcategory} onChange={setPick} />
      </form>
    </Dialog>
  );
}
