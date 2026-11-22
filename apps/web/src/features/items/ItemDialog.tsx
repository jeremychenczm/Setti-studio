import { useState, type ReactNode } from "react";
import { Globe, Library } from "lucide-react";
import { productFields, type Area, type Item, type ItemType } from "@setti/contracts";
import { ApiRequestError } from "../../shared/api/client";
import { ImagesField } from "../../shared/fields/ImagesField";
import { DiscardPrompt } from "../../shared/fields/DiscardPrompt";
import { PendingImagesField } from "../../shared/fields/PendingImagesField";
import { SpecsField } from "../../shared/fields/SpecsField";
import { useSaveWithPictures } from "../../shared/fields/useSaveWithPictures";
import { WebPageDialog } from "../../shared/fields/WebPageDialog";
import { hasCost, TYPE_ORDER, TYPES } from "../../shared/itemTypes";
import { Button, Dialog, Dot, Field, Input, Textarea } from "../../shared/ui";
import { filesFrom, useExtractProduct } from "../library/api";
import { useCreateItem, useUpdateItem } from "./api";
import { changesFrom, createBody, DETAIL_FIELDS, draftFrom, newDraft, percent, termsProblem, type Draft } from "./draft";
import { FromLibraryDialog } from "./LibraryDialogs";
import { PaymentFields } from "./PaymentFields";
import { PricingFields } from "./PricingFields";
import { RoomsField } from "./RoomsField";

interface Context {
  projectId: string;
  currency: string;
  defaultMarkupBps: number;
  taxRateBps: number;
  areas: Area[];
  onClose: () => void;
}

/** What a new item's form starts with: a blank draft of a type, or one read from a product page. */
interface Start {
  draft: Draft;
  files: File[];
  note?: string;
}

/** Add an item: pick its type first (it can't change later), then fill it in; or copy a product from the library or a web page. */
export function NewItemDialog({ onAddedFromLibrary, ...context }: Context & { onAddedFromLibrary: (item: Item) => void }) {
  const [step, setStep] = useState<"choose" | "library" | "web">("choose");
  const [start, setStart] = useState<Start | null>(null);
  if (start) return <ItemForm {...context} start={start.draft} startFiles={start.files} note={start.note} />;
  if (step === "library") return <FromLibraryDialog projectId={context.projectId} onClose={context.onClose} onAdded={onAddedFromLibrary} />;
  if (step === "web") return <FromWebPage defaultMarkupBps={context.defaultMarkupBps} onClose={context.onClose} onRead={setStart} />;
  return (
    <Dialog title="Add item" onClose={context.onClose}>
      <p className="mb-3 text-muted">What kind of item is it?</p>
      <ul className="space-y-2">
        {TYPE_ORDER.map((option) => (
          <li key={option}>
            <Choice title={<><Dot tone={TYPES[option].tone} />{TYPES[option].label}</>} hint={TYPES[option].hint}
              onClick={() => setStart({ draft: newDraft(option, context.defaultMarkupBps), files: [] })} />
          </li>
        ))}
        <li className="border-t border-line pt-2">
          <Choice title={<><Library size={14} className="text-muted" />From library</>} hint="Copy a product saved in your studio's library." onClick={() => setStep("library")} />
        </li>
        <li>
          <Choice title={<><Globe size={14} className="text-muted" />From a web page</>} hint="Paste a supplier's product page; you check what's read before adding it." onClick={() => setStep("web")} />
        </li>
      </ul>
    </Dialog>
  );
}

const Choice = ({ title, hint, onClick }: { title: ReactNode; hint: string; onClick: () => void }) => (
  <button type="button" onClick={onClick} className="w-full rounded-ui border border-line px-4 py-3 text-left hover:bg-canvas">
    <span className="flex items-center gap-2 font-medium">{title}</span>
    <span className="mt-0.5 block text-[13px] text-muted">{hint}</span>
  </button>
);

/** Reads a supplier's page into a new product item's form; only this project gets it, not the library. */
function FromWebPage({ defaultMarkupBps, onClose, onRead }: { defaultMarkupBps: number; onClose: () => void; onRead: (start: Start) => void }) {
  const extract = useExtractProduct();
  return (
    <WebPageDialog reading={extract.isPending} error={extract.error?.message ?? null} onClose={onClose}
      onRead={(url) => extract.mutateAsync(url).then((page) => {
        const { brand, sku, dimensions, finish } = page;
        onRead({
          draft: { ...newDraft("product", defaultMarkupBps), name: page.name, description: page.description, specs: page.specs, details: { brand, sku, url: page.url, dimensions, finish } },
          files: filesFrom(page),
          note: `Read from ${new URL(page.url).hostname}. Check every field against the page, and add the cost, before adding it.`,
        });
      }, () => undefined)} />
  );
}

/** Edit an item. It keeps what it opened with: saving sends only the changes, at the version it opened. */
export function EditItemDialog({ item, note, ...context }: Context & { item: Item; note?: string }) {
  const [opened] = useState(item);
  const start = draftFrom(opened);
  // Nothing priced yet (an item just copied from the library): start from the project's markup, as a new item does.
  if (hasCost(opened.type) && opened.unitCost === null && opened.unitPrice === null) start.markup = percent(context.defaultMarkupBps);
  return <ItemForm {...context} start={start} opened={opened} note={note} />;
}

/**
 * The item form. A new item's pictures wait in the form and go up once it is saved (see useSaveWithPictures).
 */
function ItemForm({ projectId, currency, taxRateBps, areas, onClose, start, startFiles, opened: openedAt, note }: Context & { start: Draft; startFiles?: File[]; opened?: Item; note?: string }) {
  const pictures = useSaveWithPictures({ start: openedAt, startFiles, uploadPath: (id) => `/items/${id}/images`, refresh: ["items", projectId], noun: "item", fromPage: openedAt === undefined && note !== undefined });
  const { opened, files, saving } = pictures;
  const [draft, setDraft] = useState(start);
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; url?: string; terms?: string }>({});
  const create = useCreateItem(projectId);
  const update = useUpdateItem(projectId, opened?.id ?? "");
  const error = create.error ?? update.error;
  const change = (patch: Partial<Draft>) => {
    if (patch.terms) setFieldErrors((current) => ({ ...current, terms: undefined }));
    setDraft((current) => ({ ...current, ...patch }));
  };
  const close = () => pictures.requestClose(onClose);

  const save = () => {
    const problems = {
      name: draft.name.trim() === "" ? "Give the item a name." : undefined,
      url: draft.details.url !== undefined && !productFields.url.safeParse(draft.details.url.trim()).success ? "Enter the product page's full web address, starting with https://." : undefined,
      terms: draft.type === "product" ? undefined : termsProblem(draft) ?? undefined,
    };
    setFieldErrors(problems);
    if (problems.name || problems.url || problems.terms) return;
    void pictures.save({
      create: () => create.mutateAsync(createBody(draft)),
      update: async (current) => {
        const changes = changesFrom(draft, current);
        return Object.keys(changes).length > 0 ? update.mutateAsync({ ...changes, version: current.version }) : current;
      },
      onDone: onClose,
    });
  };

  const message = pictures.uploadError ?? (error && (error instanceof ApiRequestError && error.status === 409
    ? "Someone changed this item since you opened it. Close it and open it again to see the latest."
    : error.message));

  return (
    <Dialog
      wide
      title={opened ? `Edit ${TYPES[draft.type].label.toLowerCase()}` : `New ${TYPES[draft.type].label.toLowerCase()}`}
      onClose={close}
      footer={pictures.closeWarning ? <DiscardPrompt message={pictures.closeWarning} onKeep={pictures.keepEditing} onDiscard={onClose} /> : (
        <>
          {/* Next to the buttons, so a failed save never looks like nothing happened. */}
          {message && <p role="alert" className="mr-auto self-center text-[13px] text-danger">{message}</p>}
          <Button disabled={saving} onClick={close}>Cancel</Button>
          <Button type="submit" form="item-form" variant="primary" disabled={saving}>{saving ? "Saving…" : opened ? "Save" : "Add item"}</Button>
        </>
      )}
    >
      <form id="item-form" className="space-y-6" onSubmit={(event) => {
        event.preventDefault();
        save();
      }}>
        <Section>
          {note && <p className="text-[13px] text-muted">{note}</p>}
          <Field label="Name" error={fieldErrors.name}>
            <Input required maxLength={160} autoFocus value={draft.name} onChange={(event) => {
              setFieldErrors((current) => ({ ...current, name: undefined }));
              change({ name: event.target.value });
            }} placeholder={PLACEHOLDERS[draft.type]} />
          </Field>
          <Field label="Description">
            <Textarea maxLength={2000} value={draft.description} onChange={(event) => change({ description: event.target.value })} />
          </Field>
        </Section>

        <Section><RoomsField draft={draft} onChange={change} areas={areas} projectId={projectId} /></Section>
        <Section><PricingFields draft={draft} onChange={change} currency={currency} /></Section>
        <Section><PaymentFields draft={draft} onChange={change} currency={currency} taxRateBps={taxRateBps} error={fieldErrors.terms} /></Section>

        {DETAIL_FIELDS[draft.type].length > 0 && (
          <Section>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {DETAIL_FIELDS[draft.type].map((field) => (
                <Field key={field.key} label={field.label} error={field.type === "url" ? fieldErrors.url : undefined}>
                  <Input type={field.type ?? "text"} maxLength={field.type === "url" ? undefined : 120} value={draft.details[field.key] ?? ""} placeholder={field.type === "url" ? "https://" : undefined}
                    onChange={(event) => {
                      if (field.type === "url") setFieldErrors((current) => ({ ...current, url: undefined }));
                      change({ details: { ...draft.details, [field.key]: event.target.value } });
                    }} />
                </Field>
              ))}
            </div>
          </Section>
        )}

        <Section><SpecsField specs={draft.specs} onChange={(specs) => change({ specs })} /></Section>

        <Section>
          {opened && <ImagesField key={`${opened.id}:${opened.images.length}`} base={`/items/${opened.id}/images`} initial={opened.images} refresh={["items", projectId]} />}
          {(!opened || files.length > 0) && (
            <PendingImagesField waiting={opened !== undefined} files={files} onChange={pictures.setFiles} disabled={saving} />
          )}
        </Section>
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
