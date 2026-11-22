import { useEffect } from "react";
import { Button, Dialog } from "../../../../shared/ui";
import type { CheckoutProps } from "../index";

/**
 * Send the client to the provider's own page to approve; the provider sends them back to the
 * payments page with `?operation=…`, which finishes it. Nothing is charged until then.
 */
export function RedirectCheckout({ start, title, onCancel }: CheckoutProps) {
  const url = typeof start.data.approveUrl === "string" ? start.data.approveUrl : null;
  useEffect(() => {
    if (url) window.location.assign(url);
  }, [url]);
  return (
    <Dialog title={title} onClose={onCancel} footer={<Button onClick={onCancel}>Close</Button>}>
      {url ? (
        <p>Taking you to the payment provider to approve this… If nothing happens, <a href={url} className="underline">continue here</a>.</p>
      ) : (
        <p className="text-danger">The payment provider didn't send a page to approve this on. Close this and try again.</p>
      )}
    </Dialog>
  );
}
