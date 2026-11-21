import { Plus, X } from "lucide-react";
import { Button, Input, Label } from "../../shared/ui";
import type { Draft } from "./draft";

/** Free label–value pairs ("Seat height · 45 cm"); rows without a label are dropped on save. */
export function SpecsField({ draft, onChange }: { draft: Draft; onChange: (patch: Partial<Draft>) => void }) {
  const setSpec = (index: number, patch: Partial<Draft["specs"][number]>) =>
    onChange({ specs: draft.specs.map((spec, i) => (i === index ? { ...spec, ...patch } : spec)) });
  return (
    <div>
      <Label>Specs</Label>
      {draft.specs.length > 0 && (
        <ul className="mt-2 space-y-2">
          {draft.specs.map((spec, index) => (
            <li key={index} className="flex items-center gap-2">
              <div className="w-2/5 shrink-0">
                <Input aria-label="Spec name" placeholder="Seat height" maxLength={60} required={spec.value.trim() !== ""} value={spec.label} onChange={(event) => setSpec(index, { label: event.target.value })} />
              </div>
              <Input aria-label="Spec value" placeholder="45 cm" maxLength={200} value={spec.value} onChange={(event) => setSpec(index, { value: event.target.value })} />
              <button type="button" aria-label="Remove spec" onClick={() => onChange({ specs: draft.specs.filter((_, i) => i !== index) })} className="rounded-ui p-1.5 text-muted hover:bg-canvas">
                <X size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button size="sm" variant="ghost" className="mt-2" onClick={() => onChange({ specs: [...draft.specs, { label: "", value: "" }] })}>
        <Plus size={14} />
        Add a spec
      </Button>
    </div>
  );
}
