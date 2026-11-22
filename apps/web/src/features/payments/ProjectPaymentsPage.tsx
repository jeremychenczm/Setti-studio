import { useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { CreditCard } from "lucide-react";
import type { CaptureReason, PaymentNode, RefundInput, ProjectPayments } from "@setti/contracts";
import { formatMoney } from "../../shared/format";
import { Button, Card, Dialog, EmptyState, Field, Input, Menu, PageHeader, Select, type MenuItem } from "../../shared/ui";
import { useActionKey, useCancelRequest, useCapture, useMarkNotDone, useRefund, useRelease, useRenew, useRequestPayments, useProjectPayments } from "./api";
import { centsFromTyped } from "./amounts";
import { History, PartsList } from "./PaymentsParts";
import { SettlementPanel, StudioSettlementHistory } from "./Settlement";

/** A hold ending within this many days gets a renew prompt on its row (decision 46). */
const RENEW_WITHIN_DAYS = 5;

type Acting = { kind: "capture" | "refund" | "release"; node: PaymentNode } | null;
const partKey = (node: PaymentNode) => `${node.itemId}:${node.nodeKey}`;

/**
 * The studio's payments for one project: each schedule part with where its money stands and what can
 * be done next (request, charge when ordered, release, renew, refund), the totals and the history.
 */
export function ProjectPaymentsPage() {
  const { projectId = "" } = useParams();
  const query = useProjectPayments(projectId);
  const request = useRequestPayments(projectId);
  const cancel = useCancelRequest(projectId);
  const renew = useRenew(projectId);
  const renewKey = useActionKey();
  const requesting = useRef(false);
  const [acting, setActing] = useState<Acting>(null);
  const [notDone, setNotDone] = useState<string | null>(null);
  // An error belongs next to the row it's about, not at the top of a long page.
  const [rowError, setRowError] = useState<{ part: string; message: string } | null>(null);

  if (query.error) return <p className="text-danger">{query.error.message}</p>;
  const data = query.data;
  if (!data) return null;
  const money = (cents: number) => formatMoney(cents, data.currency);
  const ref = (node: PaymentNode) => ({ itemId: node.itemId, nodeKey: node.nodeKey });
  const failed = (node: PaymentNode) => (error: Error) => setRowError({ part: partKey(node), message: error.message });
  const endsSoon = (node: PaymentNode) => node.holdExpiresAt !== null && new Date(node.holdExpiresAt).getTime() - Date.now() < RENEW_WITHIN_DAYS * 86_400_000;

  // Each part's renewal has its own key (decision 45): a retry of one never answers for another.
  const renewIt = (node: PaymentNode) => {
    setRowError(null);
    renew.mutate({ body: ref(node), key: `${renewKey.key}:${partKey(node)}` }, {
      onSuccess: renewKey.renew,
      onError: (error) => {
        renewKey.settle(error);
        failed(node)(error);
      },
    });
  };
  const ask = (nodes: PaymentNode[]) => {
    if (requesting.current) return; // a double click asks once
    requesting.current = true;
    setRowError(null);
    request.mutate({ body: { nodes: nodes.map(ref) } }, {
      onError: (error) => (nodes.length === 1 ? failed(nodes[0]!)(error) : setRowError({ part: "page", message: error.message })),
      onSettled: () => {
        requesting.current = false;
      },
    });
  };

  const actions = (node: PaymentNode) => {
    const more: MenuItem[] = [];
    // A part whose amount a newer version changed is settled, not released or refunded by hand.
    const settleFirst = node.state === "changed" && node.amount !== null;
    if (node.held > 0 && node.state !== "in_progress" && !settleFirst) more.push({ label: "Release hold", onSelect: () => setActing({ kind: "release", node }), danger: true });
    if (node.state === "held" && node.canRenew && !endsSoon(node)) more.push({ label: "Renew hold", onSelect: () => renewIt(node) });
    if (node.refundable > 0 && node.state !== "in_progress" && !settleFirst) more.push({ label: "Refund", onSelect: () => setActing({ kind: "refund", node }) });
    return (
      <>
        {node.state === "ready" && <Button size="sm" disabled={request.isPending} onClick={() => ask([node])}>Request</Button>}
        {node.state === "requested" && node.requestId && !node.requestFixed && <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(node.requestId!, { onError: failed(node) })}>Withdraw request</Button>}
        {node.state === "held" && <Button size="sm" variant="primary" onClick={() => setActing({ kind: "capture", node })}>Ordered: charge</Button>}
        {node.state === "held" && node.canRenew && endsSoon(node) && <Button size="sm" disabled={renew.isPending} onClick={() => renewIt(node)}>Renew hold</Button>}
        {node.state === "due" && node.canRenew && <Button size="sm" disabled={renew.isPending} onClick={() => renewIt(node)}>Hold again</Button>}
        {more.length > 0 && <Menu label={`More for ${node.itemName}`} items={more} />}
        {rowError?.part === partKey(node) && <p role="alert" className="basis-full text-right text-[13px] text-danger">{rowError.message}</p>}
      </>
    );
  };

  // The next part of each item that's ready (a deposit before progress before completion), never the whole schedule at once.
  const nextParts = data.nodes.filter((node, index, all) => node.state === "ready" && all.findIndex((other) => other.itemId === node.itemId && other.state === "ready") === index);
  const header = nextParts.length > 1 && (
    <Button disabled={request.isPending} onClick={() => ask(nextParts)}>Request the next part of each item ({nextParts.length})</Button>
  );

  return (
    <>
      <PageHeader title="Payments" subtitle="Holds, charges and refunds for what your client signed." actions={header} />
      {!data.version ? (
        <Card><EmptyState icon={<CreditCard size={28} />} title="Nothing to collect yet" text="Payments start once your client signs a version." action={<Link to={`/projects/${projectId}/approvals`} className="underline">Go to Approvals</Link>} /></Card>
      ) : (
        <>
          <Summary data={data} money={money} />
          {data.version.collectable && <SettlementPanel projectId={projectId} money={money} />}
          {!data.version.collectable && <Card className="mb-6 p-5"><p>Version {data.version.number} was signed before online payments existed. Send a new version to collect payments.</p></Card>}
          {rowError?.part === "page" && <p role="alert" className="mb-4 text-danger">{rowError.message}</p>}
          {data.nodes.length > 0 && <PartsList nodes={data.nodes} money={money} side="studio" actions={actions} holds={data.holds} />}
        </>
      )}
      {data.version?.collectable && <StudioSettlementHistory projectId={projectId} money={money} />}
      {data.operations.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-2 px-1 font-medium">History</h2>
          <History operations={data.operations} money={money} side="studio" onNotDone={setNotDone} />
        </section>
      )}
      {acting?.kind === "capture" && <AmountDialog projectId={projectId} node={acting.node} money={money} onClose={() => setActing(null)} kind="capture" />}
      {acting?.kind === "refund" && <AmountDialog projectId={projectId} node={acting.node} money={money} onClose={() => setActing(null)} kind="refund" />}
      {acting?.kind === "release" && <ReleaseDialog projectId={projectId} node={acting.node} money={money} onClose={() => setActing(null)} />}
      {notDone && <NotDoneDialog projectId={projectId} operationId={notDone} onClose={() => setNotDone(null)} />}
    </>
  );
}

function Summary({ data, money }: { data: ProjectPayments; money: (cents: number) => string }) {
  const { held, charged, refunded, fees, net } = data.summary;
  return (
    <p className="-mt-3 mb-5 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
      <span>Held <span className="text-ink">{money(held)}</span></span>
      <span>Collected <span className="font-medium text-ink">{money(charged)}</span></span>
      {refunded > 0 && <span>Refunded <span className="text-ink">{money(refunded)}</span></span>}
      <span>Fees <span className="text-ink">{money(fees)}</span></span>
      <span>Net <span className="text-ink">{money(net)}</span></span>
    </p>
  );
}

const CAPTURE_REASONS: Array<[CaptureReason, string]> = [["full", "Ordered as approved"], ["lower_price", "The supplier's price was lower"], ["fewer_units", "Fewer units were ordered"], ["other", "Something else"]];
const REFUND_REASONS = [["cancelled", "The item was cancelled"], ["price_change", "The price changed"], ["goodwill", "A goodwill refund"], ["other", "Something else"]] as const;

/** Charge a hold when ordered (all of it, or less), or refund part of what was charged. One key per attempt (decision 45). */
function AmountDialog({ projectId, node, money, onClose, kind }: { projectId: string; node: PaymentNode; money: (cents: number) => string; onClose: () => void; kind: "capture" | "refund" }) {
  const capture = useCapture(projectId);
  const refund = useRefund(projectId);
  const action = useActionKey();
  // A hold a settlement limited is charged at most the new amount (M5 decision 57).
  const most = kind === "capture" ? node.chargeable : node.refundable;
  const [amount, setAmount] = useState((most / 100).toFixed(2));
  const [reason, setReason] = useState<string>(kind === "capture" ? "full" : "cancelled");
  const cents = centsFromTyped(amount);
  const inRange = cents !== null && cents >= 1 && cents <= most;
  const less = kind === "capture" && inRange && cents < most;
  // Charging less than the hold is final and lets the rest go: say why (decision 53).
  const reasonMissing = less && reason === "full";
  const valid = inRange && !reasonMissing;
  const mutation = kind === "capture" ? capture : refund;
  const submit = () => {
    const part = { itemId: node.itemId, nodeKey: node.nodeKey, amount: cents! };
    const done = { onSuccess: onClose, onError: action.settle };
    if (kind === "capture") capture.mutate({ body: { ...part, reason: reason as CaptureReason }, key: action.key }, done);
    else refund.mutate({ body: { ...part, reason: reason as NonNullable<RefundInput["reason"]> }, key: action.key }, done);
  };
  const amountError = amount.trim() === "" ? undefined
    : cents === null ? "Enter an amount like 1500 or 1,500.00 (a dot before the cents)."
      : !inRange ? `Enter an amount from ${money(1)} to ${money(most)}.` : undefined;
  return (
    <Dialog title={kind === "capture" ? `Charge ${node.itemName}` : `Refund ${node.itemName}`} onClose={onClose} footer={(
      <>
        {mutation.error && <p role="alert" className="mr-auto self-center text-[13px] text-danger">{mutation.error.message}</p>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!valid || mutation.isPending} onClick={submit}>{mutation.isPending ? "Working…" : `${kind === "capture" ? "Charge" : "Refund"} ${valid ? money(cents) : ""}`}</Button>
      </>
    )}>
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (valid) submit();
      }}>
        <p className="text-muted">
          {kind === "capture"
            ? `${money(node.held)} is held for ${node.itemName}${node.chargeable < node.held ? `, and the latest signed version allows charging at most ${money(node.chargeable)}` : ""}. Charge what you ordered it for; anything left on the hold is released to your client at the same time. This can't be undone, but you can refund afterwards.`
            : `${money(node.refundable)} paid for ${node.itemName} (${node.label}) can still be refunded. The refund goes back to your client's payment method.`}
        </p>
        <Field label="Amount" error={amountError}>
          <Input type="text" inputMode="decimal" autoComplete="off" value={amount} autoFocus onChange={(event) => setAmount(event.target.value)} />
        </Field>
        {kind === "capture" && inRange && cents < node.held && <p className="text-[13px]">{money(node.held - cents)} goes back to your client, and can't be charged later.</p>}
        <Field label="Reason" error={reasonMissing ? "Choose why you're charging less than the hold." : undefined}>
          <Select value={reason} onChange={(event) => setReason(event.target.value)}>
            {(kind === "capture" ? CAPTURE_REASONS : REFUND_REASONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </Field>
      </form>
    </Dialog>
  );
}

/** Let go of a hold. */
function ReleaseDialog({ projectId, node, money, onClose }: { projectId: string; node: PaymentNode; money: (cents: number) => string; onClose: () => void }) {
  const release = useRelease(projectId);
  const action = useActionKey();
  return (
    <Dialog title={`Release ${node.itemName}`} onClose={onClose} footer={(
      <>
        {release.error && <p role="alert" className="mr-auto self-center text-[13px] text-danger">{release.error.message}</p>}
        <Button onClick={onClose}>Keep the hold</Button>
        <Button variant="danger" disabled={release.isPending} onClick={() => release.mutate({ body: { itemId: node.itemId, nodeKey: node.nodeKey }, key: action.key }, { onSuccess: onClose, onError: action.settle })}>{release.isPending ? "Releasing…" : "Release"}</Button>
      </>
    )}>
      <p>{money(node.held)} held on your client's payment method is let go. It isn't collected in this version; if it's in a new version your client signs, they're asked to hold it again.</p>
    </Dialog>
  );
}

/** Clearing an operation under review is a statement about money: ask first, and say what follows. */
function NotDoneDialog({ projectId, operationId, onClose }: { projectId: string; operationId: string; onClose: () => void }) {
  const markNotDone = useMarkNotDone(projectId);
  return (
    <Dialog title="It didn't happen at the payment provider" onClose={onClose} footer={(
      <>
        {markNotDone.error && <p role="alert" className="mr-auto self-center text-[13px] text-danger">{markNotDone.error.message}</p>}
        <Button onClick={onClose}>Not yet, keep checking</Button>
        <Button variant="danger" disabled={markNotDone.isPending} onClick={() => markNotDone.mutate(operationId, { onSuccess: onClose })}>{markNotDone.isPending ? "Saving…" : "Mark as not done"}</Button>
      </>
    )}>
      <p>Only do this after checking the payment provider's dashboard. Setti will treat it as never having happened: a payment request it covered can be paid again, and a product can be held again. If the money did move, your client could be charged twice.</p>
    </Dialog>
  );
}
