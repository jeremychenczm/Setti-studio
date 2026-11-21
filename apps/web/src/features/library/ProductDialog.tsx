import { useState, type ReactNode } from "react";
import { productFields, Unit, type LibraryProduct } from "@setti/contracts";
import { ApiRequestError } from "../../shared/api/client";
import { CategoryFields } from "../../shared/fields/CategoryFields";
import { ImagesField } from "../../shared/fields/ImagesField";
import { DiscardPrompt } from "../../shared/fields/DiscardPrompt";
import { PendingImagesField } from "../../shared/fields/PendingImagesField";
import { SpecsField } from "../../shared/fields/SpecsField";
import { useSaveWithPictures } from "../../shared/fields/useSaveWithPictures";
import { Button, Dialog, Field, Input, Select, Textarea } from "../../shared/ui";
import { libraryKey, useCreateProduct, useUpdateProduct } from "./api";
import { changesFrom, createBody, draftFrom, newDraft, TEXT_FIELDS, type ProductDraft } from "./draft";

const URL_HINT = "Enter the product page's full web address, starting with https://.";

/** A new product's starting point other than blank: what a product page said. */
export interface Prefill {
  draft: ProductDraft;
  files: File[];
  note: string;
}

/**
 * Add a product to the library, or edit one. Editing keeps what it opened with: saving sends only the
 * changes, at the version it opened. A new product's pictures wait in the form and go up once it is saved.
 */
export function ProductDialog({ product, prefill, onClose }: { product?: LibraryProduct; prefill?: Prefill; onClose: () => void }) {
  const pictures = useSaveWithPictures({ start: product, startFiles: prefill?.files, uploadPath: (id) => `/library/${id}/images`, refresh: libraryKey, noun: "product", fromPage: prefill !== undefined });
  const { opened, files, saving } = pictures;
  const [draft, setDraft] = useState(() => (product ? draftFrom(product) : prefill?.draft ?? newDraft()));
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; url?: string }>({});
  const create = useCreateProduct();
  const update = useUpdateProduct(opened?.id ?? "");
  const error = create.error ?? update.error;
  const change = (patch: Partial<ProductDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const close = () => pictures.requestClose(onClose);

  const save = () => {
    const problems = {
      name: draft.name.trim() === "" ? "Give the product a name." : undefined,
      url: productFields.url.safeParse(draft.url.trim()).success ? undefined : URL_HINT,
    };
    setFieldErrors(problems);
    if (problems.name || problems.url) return;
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
    ? "Someone changed this product since you opened it. Close it and open it again to see the latest."
    : error.message));

  return (
    <Dialog
      wide
      title={opened ? "Edit product" : "New product"}
      onClose={close}
      footer={pictures.closeWarning ? <DiscardPrompt message={pictures.closeWarning} onKeep={pictures.keepEditing} onDiscard={onClose} /> : (
        <>
          {/* Next to the buttons, so a failed save never looks like nothing happened. */}
          {message && <p role="alert" className="mr-auto self-center text-[13px] text-danger">{message}</p>}
          <Button disabled={saving} onClick={close}>Cancel</Button>
          <Button type="submit" form="product-form" variant="primary" disabled={saving}>{saving ? "Saving…" : opened ? "Save" : "Add product"}</Button>
        </>
      )}
    >
      <form id="product-form" className="space-y-6" onSubmit={(event) => {
        event.preventDefault();
        save();
      }}>
        <Section>
          {prefill && !opened && <p className="text-[13px] text-muted">{prefill.note}</p>}
          <Field label="Name" error={fieldErrors.name}>
            <Input required maxLength={160} autoFocus value={draft.name} placeholder="Oak dining chair" onChange={(event) => {
              setFieldErrors((current) => ({ ...current, name: undefined }));
              change({ name: event.target.value });
            }} />
          </Field>
          <CategoryFields category={draft.category} subcategory={draft.subcategory} onChange={change} />
        </Section>

        <Section>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {TEXT_FIELDS.map((field) => (
              <Field key={field.key} label={field.label} error={field.key === "url" ? fieldErrors.url : undefined}>
                <Input type={"type" in field ? field.type : "text"} maxLength={"max" in field ? field.max : undefined} value={draft[field.key]}
                  placeholder={field.key === "url" ? "https://" : undefined} onChange={(event) => {
                    if (field.key === "url") setFieldErrors((current) => ({ ...current, url: undefined }));
                    change({ [field.key]: event.target.value });
                  }} />
              </Field>
            ))}
            <Field label="Unit">
              <Select value={draft.unit} onChange={(event) => change({ unit: event.target.value as Unit })}>
                {Unit.options.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Description">
            <Textarea maxLength={2000} value={draft.description} onChange={(event) => change({ description: event.target.value })} />
          </Field>
        </Section>

        <Section><SpecsField specs={draft.specs} onChange={(specs) => change({ specs })} /></Section>

        <Section>
          {opened && <ImagesField key={`${opened.id}:${opened.images.length}`} base={`/library/${opened.id}/images`} initial={opened.images} refresh={libraryKey} />}
          {(!opened || files.length > 0) && (
            <PendingImagesField waiting={opened !== undefined} files={files} onChange={pictures.setFiles} disabled={saving} />
          )}
        </Section>
      </form>
    </Dialog>
  );
}

const Section = ({ children }: { children: ReactNode }) => <div className="space-y-4 border-t border-line pt-5 first:border-t-0 first:pt-0">{children}</div>;
