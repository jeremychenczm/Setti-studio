import { Plus, X } from "lucide-react";
import type { Spec } from "@setti/contracts";
import { Button, Input, Label } from "../ui";

/** Free label–value pairs ("Seat height · 45 cm"); rows without a label are dropped on save. */
export function SpecsField({ specs, onChange }: { specs: Spec[]; onChange: (specs: Spec[]) => void }) {
  const setSpec = (index: number, patch: Partial<Spec>) => onChange(specs.map((spec, i) => (i === index ? { ...spec, ...patch } : spec)));
  return (
    <div>
      <Label>Specs</Label>
      {specs.length > 0 && (
        <ul className="mt-2 space-y-2">
          {specs.map((spec, index) => (
            <li key={index} className="flex items-center gap-2">
              <div className="w-2/5 shrink-0">
                <Input aria-label="Spec name" placeholder="Seat height" maxLength={60} required={spec.value.trim() !== ""} value={spec.label} onChange={(event) => setSpec(index, { label: event.target.value })} />
              </div>
              <Input aria-label="Spec value" placeholder="45 cm" maxLength={200} value={spec.value} onChange={(event) => setSpec(index, { value: event.target.value })} />
              <button type="button" aria-label="Remove spec" onClick={() => onChange(specs.filter((_, i) => i !== index))} className="rounded-ui p-1.5 text-muted hover:bg-canvas">
                <X size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button size="sm" variant="ghost" className="mt-2" onClick={() => onChange([...specs, { label: "", value: "" }])}>
        <Plus size={14} />
        Add a spec
      </Button>
    </div>
  );
}
