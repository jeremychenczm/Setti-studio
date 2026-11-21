import { useRef, useState } from "react";
import { productFields } from "@setti/contracts";
import { Button, Dialog, Field, Input } from "../ui";

const URL_HINT = "Enter the product page's full web address, starting with https://.";

/**
 * Paste a supplier's product page; the server reads it into a draft that the product or item form then
 * shows for checking. Reading takes a while (the page, then the model), so the dialog says so and can't
 * be closed or sent twice meanwhile.
 */
export function WebPageDialog({ reading, error, onRead, onClose }: { reading: boolean; error: string | null; onRead: (url: string) => Promise<unknown>; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [readUrl, setReadUrl] = useState(""); // the address the shown error belongs to
  const sent = useRef(false); // set in the click's own tick, before `reading` arrives

  const read = () => {
    if (sent.current) return;
    const address = url.trim();
    if (address === "" || !productFields.url.safeParse(address).success) return setUrlError(URL_HINT);
    sent.current = true;
    setReadUrl(address);
    void onRead(address).finally(() => (sent.current = false));
  };

  return (
    <Dialog
      title="Add from a web page"
      onClose={() => !sent.current && onClose()}
      footer={
        <>
          {error && url.trim() === readUrl && <p role="alert" className="mr-auto self-center text-[13px] text-danger">{error}</p>}
          <Button disabled={reading} onClick={onClose}>Cancel</Button>
          <Button type="submit" form="web-page" variant="primary" disabled={reading}>{reading ? "Reading…" : "Read page"}</Button>
        </>
      }
    >
      <form id="web-page" className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        read();
      }}>
        <p className="text-muted">Paste the address of a supplier's product page. Setti reads its name, details, specs and pictures, and you check them before saving.</p>
        <Field label="Product page" error={urlError ?? undefined}>
          <Input type="url" required autoFocus maxLength={2000} placeholder="https://" value={url} disabled={reading} onChange={(event) => {
            setUrlError(null);
            setUrl(event.target.value);
          }} />
        </Field>
        {reading && <p className="text-[13px] text-muted">Reading the page. This can take up to a minute.</p>}
      </form>
    </Dialog>
  );
}
