import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { Boxes, ImageOff, Plus, Search } from "lucide-react";
import type { Area, Item, ItemStatus, ItemSummary, ItemType, Project } from "@setti/contracts";
import { formatMoney, formatQuantity } from "../../shared/format";
import { useDebounced } from "../../shared/useDebounced";
import { Button, Card, Dialog, Dot, EmptyState, Field, Input, Menu, PageHeader, Select, Tabs } from "../../shared/ui";
import { useItemStatuses } from "../portal/api";
import { useProject } from "../projects/api";
import { useAreas, useDeleteArea, useItems, useRenameArea, useSetRemoved } from "./api";
import { EditItemDialog, NewItemDialog } from "./ItemDialog";
import { SaveToLibraryDialog } from "./LibraryDialogs";
import { TYPE_ORDER, TYPES } from "../../shared/itemTypes";

type Grouping = "room" | "type" | "none";

/** The list controls live above the data, so switching to Removed (a new query) doesn't reset them. */
interface View {
  removed: boolean;
  grouping: Grouping;
  type: ItemType | "all";
  search: string;
}

/** One line on the page: an item, or (grouped by room) its share in one room. */
interface Row {
  key: string;
  item: Item;
  quantity: number;
  amount: number | null;
}
interface Group {
  key: string;
  title: string | null;
  area?: Area;
  rows: Row[];
}

export function ItemsPage() {
  const { projectId = "" } = useParams();
  const project = useProject(projectId).data;
  const [view, setView] = useState<View>({ removed: false, grouping: "room", type: "all", search: "" });
  const items = useItems(projectId, view.removed);
  const areas = useAreas(projectId);
  if (!project || !items.data || !areas.data) return items.error || areas.error ? <p className="text-danger">{(items.error ?? areas.error)?.message}</p> : null;
  return <Items project={project} list={items.data.items} summary={items.data.summary} areas={areas.data} view={view} onView={(patch) => setView((current) => ({ ...current, ...patch }))} />;
}

function Items({ project, list, summary, areas, view, onView }: {
  project: Project;
  list: Item[];
  summary: ItemSummary;
  areas: Area[];
  view: View;
  onView: (patch: Partial<View>) => void;
}) {
  const { removed, grouping, type, search } = view;
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<{ item: Item; note?: string } | null>(null);
  const [savingToLibrary, setSavingToLibrary] = useState<Item | null>(null);
  const [renaming, setRenaming] = useState<Area | null>(null);
  const deleteArea = useDeleteArea(project.id);
  const statuses = new Map((useItemStatuses(project.id).data ?? []).map((status) => [status.itemId, status]));
  // A refused room delete stops being news once the items change (moved, restored, removed).
  const resetDelete = deleteArea.reset;
  useEffect(() => resetDelete(), [list, resetDelete]);
  const query = useDebounced(search.trim().toLowerCase());
  const filtered = !removed && type === "all" && query === "";

  const shown = list.filter((item) => (type === "all" || item.type === type) && (query === "" || `${item.name} ${item.description} ${Object.values(item.details).join(" ")}`.toLowerCase().includes(query)));
  const groups = groupItems(shown, areas, grouping, { showEmptyRooms: filtered });
  const money = (cents: number) => formatMoney(cents, project.currency);
  const context = { projectId: project.id, currency: project.currency, defaultMarkupBps: project.defaultMarkupBps, taxRateBps: project.taxRateBps, areas };

  const addItem = (
    <Button variant="primary" onClick={() => setAdding(true)}>
      <Plus size={16} />
      Add item
    </Button>
  );

  return (
    <>
      <PageHeader title="Items" actions={addItem} />

      <p className="-mt-3 mb-5 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
        <span><span className="text-ink">{summary.count}</span> {summary.count === 1 ? "item" : "items"}</span>
        <span>Client total <span className="font-medium text-ink">{money(summary.clientTotal)}</span></span>
        {summary.tax > 0 && <span>Tax <span className="text-ink">{money(summary.tax)}</span> · With tax <span className="text-ink">{money(summary.total)}</span></span>}
        <span>Cost <span className="text-ink">{money(summary.costTotal)}</span></span>
        <span>Profit <span className="text-ink">{money(summary.profit)}</span></span>
        {summary.unpriced > 0 && <span className="text-warning">{summary.unpriced} unpriced</span>}
        {summary.withoutCost > 0 && <span className="text-warning">{summary.withoutCost} without cost</span>}
      </p>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs<"items" | "removed">
          value={removed ? "removed" : "items"}
          onChange={(value) => onView({ removed: value === "removed" })}
          items={[{ value: "items", label: "Items" }, { value: "removed", label: "Removed" }]}
        />
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div className="relative min-w-40 flex-1 sm:w-48 sm:flex-none">
            <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
            <Input type="search" aria-label="Search items" placeholder="Search items" value={search} onChange={(event) => onView({ search: event.target.value })} className="pl-8" />
          </div>
          <div className="w-36">
            <Select aria-label="Type" value={type} onChange={(event) => onView({ type: event.target.value as ItemType | "all" })}>
              <option value="all">All types</option>
              {TYPE_ORDER.map((option) => <option key={option} value={option}>{TYPES[option].plural}</option>)}
            </Select>
          </div>
          <div className="w-40">
            <Select aria-label="Group by" value={grouping} onChange={(event) => onView({ grouping: event.target.value as Grouping })}>
              <option value="room">Group by room</option>
              <option value="type">Group by type</option>
              <option value="none">No grouping</option>
            </Select>
          </div>
        </div>
      </div>

      {deleteArea.error && <p className="mb-3 text-[13px] text-danger">{deleteArea.error.message}</p>}

      {groups.length === 0 || (list.length === 0 && !removed) ? (
        <Card>
          {removed ? (
            <EmptyState icon={<Boxes size={28} />} title="No removed items" text="Removed items show up here. You can restore them anytime." />
          ) : list.length === 0 ? (
            <EmptyState icon={<Boxes size={28} />} title="No items yet" text="Add the products, work packages, fees and allowances this project will deliver." action={addItem} />
          ) : (
            <EmptyState icon={<Search size={28} />} title="No items match" text="Try another type or search." />
          )}
        </Card>
      ) : (
        <div className="space-y-6">
          {groups.map((group) => (
            <section key={group.key}>
              {group.title !== null && (
                <header className="mb-2 flex items-center gap-2 px-1">
                  <h2 className="min-w-0 flex-1 truncate font-medium">{group.title}</h2>
                  <span className="text-[13px] text-muted">
                    {group.rows.length} · {money(group.rows.reduce((sum, row) => sum + (row.amount ?? 0), 0))}
                  </span>
                  {group.area && (
                    <Menu
                      label={`Actions for ${group.title}`}
                      items={[
                        { label: "Rename room", onSelect: () => setRenaming(group.area!) },
                        { label: "Delete room", danger: true, onSelect: () => deleteArea.mutate(group.area!.id) },
                      ]}
                    />
                  )}
                </header>
              )}
              <Card>
                {group.rows.length === 0 ? (
                  <p className="px-4 py-3 text-[13px] text-muted">Nothing in this room yet.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {group.rows.map((row) => <ItemRow key={row.key} row={row} status={statuses.get(row.item.id)} money={money} onEdit={() => setEditing({ item: row.item })} onSaveToLibrary={() => setSavingToLibrary(row.item)} />)}
                  </ul>
                )}
              </Card>
            </section>
          ))}
        </div>
      )}

      {adding && (
        <NewItemDialog {...context} onClose={() => setAdding(false)} onAddedFromLibrary={(item) => {
          setAdding(false);
          setEditing({ item, note: "Added from your library. Set its rooms, quantity and price here; if you close without saving, it stays in the list unpriced." });
        }} />
      )}
      {editing && <EditItemDialog {...context} item={editing.item} note={editing.note} onClose={() => setEditing(null)} />}
      {savingToLibrary && <SaveToLibraryDialog item={savingToLibrary} onClose={() => setSavingToLibrary(null)} />}
      {renaming && <RenameRoomDialog projectId={project.id} area={renaming} onClose={() => setRenaming(null)} />}
    </>
  );
}

/** Rooms in their order, then items with no room; or by type; or one plain list. */
function groupItems(items: Item[], areas: Area[], grouping: Grouping, { showEmptyRooms }: { showEmptyRooms: boolean }): Group[] {
  const whole = (item: Item): Row => ({ key: item.id, item, quantity: item.quantity, amount: item.lineTotal });
  if (grouping === "none") return items.length ? [{ key: "all", title: null, rows: items.map(whole) }] : [];
  if (grouping === "type") {
    return TYPE_ORDER.map((type) => ({ key: type, title: TYPES[type].plural, rows: items.filter((item) => item.type === type).map(whole) }))
      .filter((group) => group.rows.length > 0);
  }
  const inRoom = (areaId: string | null): Row[] =>
    items.flatMap((item) => item.placements.filter((placement) => placement.areaId === areaId)
      .map((placement) => ({ key: `${item.id}:${areaId}`, item, quantity: placement.quantity, amount: placement.amount })));
  const rooms: Group[] = areas.map((area) => ({ key: area.id, title: area.name, area, rows: inRoom(area.id) }));
  return [...rooms, { key: "none", title: "No room", rows: inRoom(null) }]
    .filter((group) => group.rows.length > 0 || (showEmptyRooms && group.area !== undefined));
}

function ItemRow({ row, status, money, onEdit, onSaveToLibrary }: { row: Row; status?: ItemStatus; money: (cents: number) => string; onEdit: () => void; onSaveToLibrary: () => void }) {
  const { item } = row;
  const setRemoved = useSetRemoved(item.projectId);
  const removed = item.removedAt !== null;
  const price = item.unitPrice === null ? "· No price yet" : `× ${money(item.unitPrice)}`;
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      {item.images[0] ? (
        <img src={item.images[0].url} alt="" className="h-10 w-10 shrink-0 rounded-ui border border-line object-cover" />
      ) : (
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-ui border border-line bg-canvas text-muted"><ImageOff size={14} /></span>
      )}
      <button type="button" onClick={onEdit} className="min-w-0 flex-1 text-left">
        <p className="truncate font-medium">{item.name}</p>
        <p className="mt-0.5 flex items-center gap-1.5 text-[13px] text-muted">
          <Dot tone={TYPES[item.type].tone} />
          <span className="shrink-0 whitespace-nowrap text-ink">{TYPES[item.type].label}</span>
          <span className="truncate">· {formatQuantity(row.quantity)} {item.unit} {price}</span>
        </p>
        {status && status.state !== "not_sent" && <ClientStatus status={status} />}
      </button>
      <span className="shrink-0 tabular-nums">{row.amount === null ? <span className="text-muted">—</span> : money(row.amount)}</span>
      <Menu
        label={`Actions for ${item.name}`}
        items={[
          { label: "Edit", onSelect: onEdit },
          ...(item.type === "product" && !removed ? [{ label: "Save to library", onSelect: onSaveToLibrary }] : []),
          { label: removed ? "Restore" : "Remove", danger: !removed, onSelect: () => setRemoved.mutate({ id: item.id, removed: !removed }) },
        ]}
      />
    </li>
  );
}

function RenameRoomDialog({ projectId, area, onClose }: { projectId: string; area: Area; onClose: () => void }) {
  const rename = useRenameArea(projectId);
  const [name, setName] = useState(area.name);
  return (
    <Dialog
      title="Rename room"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="rename-room" variant="primary" disabled={rename.isPending || name.trim() === "" || name.trim() === area.name}>Save</Button>
        </>
      }
    >
      <form id="rename-room" onSubmit={(event) => {
        event.preventDefault();
        rename.mutate({ id: area.id, name }, { onSuccess: onClose });
      }}>
        <Field label="Room name">
          <Input required maxLength={60} autoFocus value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        {rename.error && <p className="mt-3 text-[13px] text-danger">{rename.error.message}</p>}
      </form>
    </Dialog>
  );
}

const STATE: Record<Exclude<ItemStatus["state"], "not_sent">, { label: string; tone: "warning" | "success" | "danger" }> = {
  waiting: { label: "Waiting", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
};

/** Where the item stands with the client, and a flag when it changed after that version went out. */
function ClientStatus({ status }: { status: ItemStatus }) {
  const state = STATE[status.state as keyof typeof STATE];
  return (
    <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
      <Dot tone={state.tone} />
      {state.label} in V{status.versionNumber}
      {status.changed && <span className="font-medium text-warning">· Changed since V{status.versionNumber}</span>}
    </p>
  );
}
