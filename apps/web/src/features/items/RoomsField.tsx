import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Unit, type Area } from "@setti/contracts";
import { Button, Input, Label, Select } from "../../shared/ui";
import { useCreateArea } from "./api";
import type { Draft } from "./draft";

const NEW_ROOM = "__new";

/**
 * Where the item goes and how many in each room (decision 17); the item's quantity is the sum.
 * A room can be made on the spot. Each room appears once.
 */
export function RoomsField({ draft, onChange, areas, projectId }: { draft: Draft; onChange: (patch: Partial<Draft>) => void; areas: Area[]; projectId: string }) {
  const createArea = useCreateArea(projectId);
  const [naming, setNaming] = useState<number | null>(null); // the row whose room is being created
  const [newName, setNewName] = useState("");
  const setRoom = (index: number, patch: Partial<Draft["rooms"][number]>) =>
    onChange({ rooms: draft.rooms.map((room, i) => (i === index ? { ...room, ...patch } : room)) });
  const used = new Set(draft.rooms.map((room) => room.areaId));
  const unused = [null, ...areas.map((area) => area.id)].find((id) => !used.has(id));

  const stopNaming = () => {
    setNaming(null);
    setNewName("");
    createArea.reset();
  };
  const addRoom = (index: number) => createArea.mutate(newName, {
    onSuccess: (area) => {
      setRoom(index, { areaId: area.id });
      stopNaming();
    },
  });

  return (
    <div>
      <div className="flex items-end justify-between gap-3">
        <Label>Rooms and quantities</Label>
        <div className="w-28">
          <Select aria-label="Unit" value={draft.unit} onChange={(event) => onChange({ unit: event.target.value as Draft["unit"] })}>
            {Unit.options.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
          </Select>
        </div>
      </div>
      <ul className="mt-2 space-y-2">
        {draft.rooms.map((room, index) => (
          <li key={index} className="flex items-center gap-2">
            {naming === index ? (
              <>
                <Input autoFocus required={false} placeholder="Room name" aria-label="New room name" value={newName} maxLength={60}
                  onChange={(event) => setNewName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (newName.trim()) addRoom(index);
                    }
                    if (event.key === "Escape") {
                      event.stopPropagation(); // cancel the room name, not the whole item dialog
                      stopNaming();
                    }
                  }} />
                <Button size="sm" variant="primary" disabled={!newName.trim() || createArea.isPending} onClick={() => addRoom(index)}>Add</Button>
                <Button size="sm" variant="ghost" onClick={stopNaming}>Cancel</Button>
              </>
            ) : (
              <>
                <div className="min-w-0 flex-1">
                  <Select aria-label="Room" value={room.areaId ?? ""} onChange={(event) => {
                    if (event.target.value === NEW_ROOM) return setNaming(index);
                    setRoom(index, { areaId: event.target.value || null });
                  }}>
                    <option value="" disabled={room.areaId !== null && used.has(null)}>No room</option>
                    {areas.map((area) => <option key={area.id} value={area.id} disabled={area.id !== room.areaId && used.has(area.id)}>{area.name}</option>)}
                    <option value={NEW_ROOM}>New room…</option>
                  </Select>
                </div>
                <div className="w-28 shrink-0">
                  <Input aria-label="Quantity" type="number" min={0.001} max={100000} step={0.001} required inputMode="decimal"
                    value={room.quantity} onChange={(event) => setRoom(index, { quantity: event.target.value })} />
                </div>
                <button type="button" aria-label="Remove room" disabled={draft.rooms.length === 1}
                  onClick={() => onChange({ rooms: draft.rooms.filter((_, i) => i !== index) })}
                  className="rounded-ui p-1.5 text-muted hover:bg-canvas disabled:opacity-30">
                  <X size={16} />
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {createArea.error && <p className="mt-1 text-[13px] text-danger">{createArea.error.message}</p>}
      {unused !== undefined && (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => onChange({ rooms: [...draft.rooms, { areaId: unused, quantity: "1" }] })}>
          <Plus size={14} />
          Add another room
        </Button>
      )}
    </div>
  );
}
