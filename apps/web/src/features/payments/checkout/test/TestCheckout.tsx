import { useState } from "react";
import { Button, Dialog } from "../../../../shared/ui";
import { approveTest } from "../../api";
import type { CheckoutProps } from "../index";

/** The test provider's stand-in for a provider's approval page: development only, moves no money. */
export function TestCheckout({ start, title, onApproved, onCancel }: CheckoutProps) {
  const [error, setError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const approve = () => {
    setApproving(true);
    approveTest(String(start.data.approve)).then(onApproved, (failure: Error) => {
      setApproving(false);
      setError(failure.message);
    });
  };
  return (
    <Dialog
      title={title}
      onClose={onCancel}
      footer={(
        <>
          {error && <p role="alert" className="mr-auto self-center text-[13px] text-danger">{error}</p>}
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="primary" disabled={approving} onClick={approve}>Approve (test)</Button>
        </>
      )}
    >
      <p>This is the test payment provider. No money moves. Approve to continue as if you had approved with a real provider.</p>
    </Dialog>
  );
}
