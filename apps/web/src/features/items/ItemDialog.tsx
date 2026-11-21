import { useState, type ReactNode } from "react";
import type { Area, Item, ItemType } from "@setti/contracts";
import { ApiRequestError } from "../../shared/api/client";
import { Button, Dialog, Dot, Field, Input, Textarea } from "../../shared/ui";
import { useCreateItem, useUpdateItem } from "./api";
import { changesFrom, createBody, DETAIL_FIELDS, draftFrom, newDraft, type Draft } from "./draft";
import { ImagesField } from "./ImagesField";
import { PricingFields } from "./PricingFields";
import { RoomsField } from "./RoomsField";
import { SpecsField } from "./SpecsField";
import { TYPE_ORDER, TYPES } from "../../shared/itemTypes";

interface Context {
  projectId: string;
  currency: string;
  defaultMarkupBps: number;
  areas: Area[];
  onClose: () => void;
}

/** Add an item: pick its type first (it can't change later), then fill it in. */
export function NewItemDialog(context: Context) {
  const [type, setType] = useState<ItemType | null>(null);
  if (type) return <ItemForm {...context} start={newDraft(type, context.defaultMarkupBps)} />;
  return (
    <Dialog title="Add item" onClose={context.onClose}>
      <p className="mb-3 text-muted">What kind of item is it?</p>
      <ul className="space-y-2">
        {TYPE_ORDER.map((option) => (
          <li key={option}>
            <button type="button" onClick={() => setType(option)} className="w-full rounded-ui border border-line px-4 py-3 text-left hover:bg-canvas">
              <span className="flex items-center gap-2 font-medium"><Dot tone={TYPES[option].tone} />{TYPES[option].label}</span>
              <span className="mt-0.5 block text-[13px] text-muted">{TYPES[option].hint}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/** Edit an item. It keeps what it opened with: saving sends only the changes, at the version it opened. */
export function EditItemDialog({ item, ...context }: Context & { item: Item }) {
  const [opened] = useState(item);
  return <ItemForm {...context} start={draftFrom(opened)} opened={opened} />;
}

function ItemForm({ projectId, currency, areas, onClose, start, opened }: Context & { start: Draft; opened?: Item }) {
  const [draft, setDraft] = useState(start);
  const create = useCreateItem(projectId);
  const update = useUpdateItem(projectId, opened?.id ?? "");
  const saving = create.isPending || update.isPending;
  const error = create.error ?? update.error;
  const change = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

  const [nameError, setNameError] = useState<string | null>(null);
  const save = () => {
    if (draft.name.trim() === "") return setNameError("Give the item a name.");
    if (!opened) return create.mutate(createBody(draft), { onSuccess: onClose });
    const changes = changesFrom(draft, opened);
    if (Object.keys(changes).length === 0) return onClose();
    update.mutate({ ...changes, version: opened.version }, { onSuccess: onClose });
  };

  return (
    <Dialog
      wide
      title={opened ? `Edit ${TYPES[draft.type].label.toLowerCase()}` : `New ${TYPES[draft.type].label.toLowerCase()}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="item-form" variant="primary" disabled={saving}>{opened ? "Save" : "Add item"}</Button>
        </>
      }
    >
      <form id="item-form" className="space-y-6" onSubmit={(event) => {
        event.preventDefault();
        save();
      }}>
        <Section>
          <Field label="Name">
            <Input required maxLength={160} autoFocus value={draft.name} onChange={(event) => {
              setNameError(null);
              change({ name: event.target.value });
            }} placeholder={PLACEHOLDERS[draft.type]} />
          </Field>
          {nameError && <p className="-mt-2 text-[13px] text-danger">{nameError}</p>}
          <Field label="Description">
            <Textarea maxLength={2000} value={draft.description} onChange={(event) => change({ description: event.target.value })} />
          </Field>
        </Section>

        <Section><RoomsField draft={draft} onChange={change} areas={areas} projectId={projectId} /></Section>
        <Section><PricingFields draft={draft} onChange={change} currency={currency} /></Section>

        {DETAIL_FIELDS[draft.type].length > 0 && (
          <Section>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {DETAIL_FIELDS[draft.type].map((field) => (
                <Field key={field.key} label={field.label}>
                  <Input type={field.type ?? "text"} maxLength={field.type === "url" ? undefined : 120} value={draft.details[field.key] ?? ""}
                    onChange={(event) => change({ details: { ...draft.details, [field.key]: event.target.value } })} />
                </Field>
              ))}
            </div>
          </Section>
        )}

        <Section><SpecsField draft={draft} onChange={change} /></Section>

        <Section>
          {opened ? <ImagesField item={opened} /> : <p className="text-[13px] text-muted">You can add images once the item is saved.</p>}
        </Section>

        {error && (
          <p className="text-[13px] text-danger">
            {error instanceof ApiRequestError && error.status === 409
              ? "Someone changed this item since you opened it. Close it and open it again to see the latest."
              : error.message}
          </p>
        )}
      </form>
    </Dialog>
  );
}

const PLACEHOLDERS: Record<ItemType, string> = {
  product: "Oak dining table",
  work: "Kitchen plumbing",
  service: "Concept design",
  allowance: "Lighting allowance",
};

const Section = ({ children }: { children: ReactNode }) => <div className="space-y-4 border-t border-line pt-5 first:border-t-0 first:pt-0">{children}</div>;
