import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { CreditCard } from "lucide-react";
import { SAVE_METHOD_STATEMENT, type CheckoutStart, type ClientPayments } from "@setti/contracts";
import { formatMoney, relativeTime } from "../../shared/format";
import { Button, Card, Checkbox, Dot, EmptyState, PageHeader } from "../../shared/ui";
import { useActionKey, useCancelCheckout, useClientPayments, useFinish, usePayWithSaved, usePlaceHolds, useRemoveMethod, useStartCheckout, useStartSaveMethod } from "./api";
import { Checkout } from "./checkout";
import { History, PartsList } from "./PaymentsParts";
import { SettlementHistory } from "./Settlement";

type Notice = { text: string; tone: "success" | "danger" | "neutral" };
type Active = { start: CheckoutStart; title: string };

/** What happened to an operation, in the client's words, once the page has its latest state. */
function outcomeNotice(data: ClientPayments, operationId: string): Notice {
  const operation = data.operations.find((entry) => entry.id === operationId);
  if (!operation) return { text: "Your payments are up to date below.", tone: "neutral" };
  if (operation.status === "succeeded") {
    const text = operation.kind === "save_method"
      ? (data.toHold.length > 0 ? "Your payment method is saved, but the products below still need to be held. Try again with it below." : data.holds ? "Your payment method is saved, and your products are held." : "Your payment method is saved, and your products are paid.")
      : operation.kind === "hold" ? "Held. Nothing is charged until the studio orders it." : "Paid. Thank you.";
    return { text, tone: "success" };
  }
  if (operation.status === "needs_buyer") return { text: "The payment provider hasn't confirmed your approval yet. Continue below to finish, or cancel it.", tone: "neutral" };
  if (operation.status === "failed") return { text: "That didn't go through, and nothing was charged. You can try again below.", tone: "danger" };
  return { text: "The payment provider is still working on this. This page updates by itself.", tone: "neutral" };
}

/**
 * The client's payments for one project: what to do now (hold products, pay what the studio asked
 * for), what's been paid, saved payment methods and the history. Nothing here names a provider.
 */
export function ClientPaymentsPage() {
  const { projectId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const finish = useFinish(projectId);
  const cancel = useCancelCheckout(projectId);
  const [active, setActive] = useState<Active | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  // Back from the provider's page (?operation=…): finish (or call off) first, then read the page, so the
  // two never ask the provider about the same approval at once. Done once, whatever React re-runs.
  const returned = params.get("operation");
  const cancelled = params.has("cancelled");
  const handled = useRef<string | null>(null);
  const [returnSettled, setReturnSettled] = useState(!returned);
  useEffect(() => {
    if (!returned || handled.current === returned) return;
    handled.current = returned;
    const done = () => {
      setParams({}, { replace: true });
      setReturnSettled(true);
    };
    if (cancelled) {
      cancel.mutate(returned, {
        onSuccess: () => setNotice({ text: "You left the payment provider's page, so nothing was charged. You can start again below.", tone: "neutral" }),
        onSettled: done,
      });
      return;
    }
    finish.mutate(returned, {
      onSuccess: (data) => setNotice(outcomeNotice(data, returned)),
      onError: (error) => setNotice({ text: error.message, tone: "danger" }),
      onSettled: done,
    });
  }, [returned, cancelled, finish, cancel, setParams]);

  const query = useClientPayments(projectId, returnSettled);
  if (query.error) return <p className="text-danger">{query.error.message}</p>;
  const data = query.data;
  if (!data) return finish.isPending ? <p className="text-muted">Finishing with the payment provider…</p> : null;
  const money = (cents: number) => formatMoney(cents, data.currency);

  const approve = (operationId: string) => {
    setActive(null);
    finish.mutate(operationId, {
      onSuccess: (latest) => setNotice(outcomeNotice(latest, operationId)),
      onError: (error) => setNotice({ text: error.message, tone: "danger" }),
    });
  };
  const callOff = (operationId: string) => {
    setActive(null);
    cancel.mutate(operationId, { onSuccess: () => setNotice({ text: "Cancelled. Nothing was charged.", tone: "neutral" }) });
  };

  return (
    <>
      <PageHeader title="Payments" subtitle={<Link to={`/portal/projects/${projectId}`} className="underline">Back to the project</Link>} />
      {notice && <p role="status" className={`mb-4 ${notice.tone === "danger" ? "text-danger" : notice.tone === "success" ? "text-success" : "text-muted"}`}>{notice.text}</p>}
      {(finish.isPending || cancel.isPending) && <p className="mb-4 text-muted">Checking with the payment provider…</p>}

      {!data.version ? (
        <Card><EmptyState icon={<CreditCard size={28} />} title="Nothing to pay yet" text="Payments start once you've signed a version of the project." /></Card>
      ) : !data.version.collectable ? (
        <Card className="p-5"><p>Version {data.version.number} was signed before online payments were set up. The studio will send a new version to collect payments.</p></Card>
      ) : (
        <ToDo projectId={projectId} data={data} money={money} busy={finish.isPending || cancel.isPending} onCheckout={setActive} onCancel={callOff} />
      )}

      {data.nodes.some((node) => node.state !== "not_due") && (
        <Section title="Your items"><PartsList nodes={data.nodes} money={money} side="client" holds={data.holds} /></Section>
      )}
      <SettlementHistory settlements={data.settlements} money={money} side="client" />
      {data.methods.length > 0 && <Methods projectId={projectId} data={data} />}
      {data.operations.length > 0 && <Section title="History"><History operations={data.operations} money={money} side="client" /></Section>}

      {active && <Checkout start={active.start} settings={data.checkout.provider === active.start.provider ? data.checkout.settings : {}} title={active.title} onApproved={() => approve(active.start.operationId)} onCancel={() => callOff(active.start.operationId)} />}
    </>
  );
}

/** "Oak dining table" or "Concept design, Kitchen joinery". */
const namesOf = (data: ClientPayments, operationId: string) => [...new Set(data.operations.find((entry) => entry.id === operationId)?.parts.map((part) => part.itemName) ?? [])].join(", ");

function ToDo({ projectId, data, money, busy, onCheckout, onCancel }: {
  projectId: string;
  data: ClientPayments;
  money: (cents: number) => string;
  busy: boolean;
  onCheckout: (active: Active) => void;
  onCancel: (operationId: string) => void;
}) {
  const nothing = data.toHold.length === 0 && data.requested.length === 0 && data.open.length === 0;
  return (
    <>
      {data.open.map((open) => {
        const names = namesOf(data, open.operationId);
        const what = open.kind === "save_method" ? "Saving a payment method" : `${open.kind === "hold" ? "Hold" : "Payment"}${names ? ` for ${names}` : ""}`;
        return (
          <Card key={open.operationId} className="mb-4 flex flex-wrap items-center justify-between gap-3 p-5">
            <p className="min-w-0 [overflow-wrap:anywhere]">
              <span className="font-medium">{what}</span>
              {open.amount > 0 && <span className="text-muted"> · {money(open.amount)}</span>}
              <span className="block text-[13px] text-muted">
                {open.status === "needs_buyer" ? "Waiting for you to approve it with the payment provider." : "The payment provider is still working on this. This page updates by itself."}
              </span>
            </p>
            {open.status === "needs_buyer" && (
              <span className="flex gap-2">
                <Button disabled={busy} onClick={() => onCancel(open.operationId)}>Cancel</Button>
                <Button variant="primary" disabled={busy} onClick={() => onCheckout({ start: { operationId: open.operationId, provider: open.provider, data: open.checkout ?? {} }, title: what })}>Continue</Button>
              </span>
            )}
          </Card>
        );
      })}
      {data.toHold.some((part) => part.replaces !== null) && <NewAmounts projectId={projectId} data={data} money={money} onCheckout={onCheckout} />}
      {data.toHold.some((part) => part.replaces === null) && <Holds projectId={projectId} data={data} money={money} onCheckout={onCheckout} />}
      {data.requested.length > 0 && <Requested projectId={projectId} data={data} money={money} onCheckout={onCheckout} />}
      {nothing && <Card className="mb-6 p-5"><p className="text-muted">Nothing to pay right now. When the studio asks for a payment, it shows up here.</p></Card>}
    </>
  );
}

/** Products approved and signed for: hold each on a saved method (or one by one where methods can't be saved). */
function Holds({ projectId, data, money, onCheckout }: { projectId: string; data: ClientPayments; money: (cents: number) => string; onCheckout: (active: Active) => void }) {
  const save = useStartSaveMethod(projectId);
  const hold = usePlaceHolds(projectId);
  const single = useStartCheckout(projectId);
  const saveKey = useActionKey();
  const holdKeys = useActionKey();
  const due = data.toHold.filter((part) => part.replaces === null);
  const total = due.reduce((sum, part) => sum + part.amount, 0);
  const method = data.methods[0];
  const error = save.error ?? hold.error ?? single.error;
  const verb = data.holds ? "Hold" : "Pay";

  return (
    <Card className="mb-4 p-5">
      <p className="font-medium">{verb} {money(total)} for {due.length} {due.length === 1 ? "product" : "products"}</p>
      <p className="mt-1 text-[13px] text-muted">
        {data.holds
          ? "Each product you approved is held on your payment method and charged only when the studio orders it. If a product changes or is cancelled, its hold changes or is released."
          : "Each product you approved is paid now; if one changes or is cancelled, the difference is refunded."}
      </p>
      <ul className="mt-3 space-y-1">
        {due.map((part) => (
          <li key={`${part.itemId}:${part.nodeKey}`} className="flex flex-wrap items-center justify-between gap-2">
            <span className="[overflow-wrap:anywhere]">{part.itemName}</span>
            <span className="flex items-center gap-3 tabular-nums">
              {money(part.amount)}
              {!data.savesMethods && (
                <Button size="sm" disabled={single.isPending} onClick={() => single.mutate({ input: { target: { kind: "hold", itemId: part.itemId, nodeKey: part.nodeKey } }, key: `${holdKeys.key}:${part.itemId}` }, {
                  onSuccess: (start) => {
                    holdKeys.renew();
                    onCheckout({ start, title: `${verb} ${money(part.amount)} for ${part.itemName}` });
                  },
                  onError: holdKeys.settle,
                })}>{verb}</Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {data.savesMethods && (
        <div className="mt-4 border-t border-line pt-4">
          {method ? (
            <Button variant="primary" disabled={hold.isPending} onClick={() => hold.mutate(method.id)}>{hold.isPending ? "Working…" : `${verb} ${money(total)} with ${method.label}`}</Button>
          ) : (
            <>
              <p className="mb-3 text-[13px] text-muted">You save a payment method for this project once; the products above are {data.holds ? "held" : "paid"} with it as soon as you approve. {SAVE_METHOD_STATEMENT}</p>
              <Button variant="primary" disabled={save.isPending} onClick={() => save.mutate(saveKey.key, {
                onSuccess: (start) => {
                  saveKey.renew();
                  onCheckout({ start, title: `Save a payment method and ${verb.toLowerCase()} ${money(total)}` });
                },
                onError: saveKey.settle,
              })}>{save.isPending ? "Starting…" : `Save and ${verb.toLowerCase()} ${money(total)}`}</Button>
            </>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error.message}</p>}
    </Card>
  );
}

/**
 * Holds a settlement couldn't move to the amount the client signed (M5 decision 57): the client approves
 * the new amount with the provider, and the old hold is released once the new one is in.
 */
function NewAmounts({ projectId, data, money, onCheckout }: { projectId: string; data: ClientPayments; money: (cents: number) => string; onCheckout: (active: Active) => void }) {
  const start = useStartCheckout(projectId);
  const keys = useActionKey();
  const parts = data.toHold.filter((part) => part.replaces !== null);
  return (
    <Card className="mb-4 p-5">
      <p className="font-medium">Confirm {parts.length === 1 ? "a new amount" : "new amounts"}</p>
      <p className="mt-1 text-[13px] text-muted">The studio couldn't move {parts.length === 1 ? "this hold" : "these holds"} to the amount you signed. Your current hold stays until you approve the new one; then it's released.</p>
      <ul className="mt-3 space-y-1">
        {parts.map((part) => (
          <li key={`${part.itemId}:${part.nodeKey}`} className="flex flex-wrap items-center justify-between gap-2">
            <span className="[overflow-wrap:anywhere]">{part.itemName} <span className="text-muted">· {money(part.replaces!)} held now</span></span>
            <Button size="sm" variant="primary" disabled={start.isPending} onClick={() => start.mutate({ input: { target: { kind: "hold", itemId: part.itemId, nodeKey: part.nodeKey } }, key: `${keys.key}:${part.itemId}` }, {
              onSuccess: (started) => {
                keys.renew();
                onCheckout({ start: started, title: `Hold ${money(part.amount)} for ${part.itemName}` });
              },
              onError: keys.settle,
            })}>Hold {money(part.amount)}</Button>
          </li>
        ))}
      </ul>
      {start.error && <p role="alert" className="mt-3 text-[13px] text-danger">{start.error.message}</p>}
    </Card>
  );
}

/** What the studio asked for: pay it all with a saved method, or through the provider's checkout. */
function Requested({ projectId, data, money, onCheckout }: { projectId: string; data: ClientPayments; money: (cents: number) => string; onCheckout: (active: Active) => void }) {
  const checkout = useStartCheckout(projectId);
  const pay = usePayWithSaved(projectId);
  const checkoutKey = useActionKey();
  const payKey = useActionKey();
  const [saveMethod, setSaveMethod] = useState(false);
  const total = data.requested.reduce((sum, request) => sum + request.amount, 0);
  const requestIds = data.requested.map((request) => request.id);
  const method = data.methods[0];
  const error = checkout.error ?? pay.error;

  return (
    <Card className="mb-4 p-5">
      <p className="font-medium">The studio asked for {money(total)}</p>
      <ul className="mt-3 space-y-1">
        {data.requested.map((request) => (
          <li key={request.id} className="flex flex-wrap justify-between gap-2">
            <span className="[overflow-wrap:anywhere]">{request.itemName} <span className="text-muted">· {request.label} · asked {relativeTime(request.requestedAt)}</span></span>
            <span className="tabular-nums">{money(request.amount)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
        {method && (
          <Button variant="primary" disabled={pay.isPending} onClick={() => pay.mutate({ requestIds, methodId: method.id, key: payKey.key }, { onSuccess: payKey.renew, onError: payKey.settle })}>
            {pay.isPending ? "Paying…" : `Pay ${money(total)} with ${method.label}`}
          </Button>
        )}
        <Button variant={method ? "secondary" : "primary"} disabled={checkout.isPending} onClick={() => checkout.mutate({ input: { target: { kind: "requests", requestIds }, saveMethod }, key: checkoutKey.key }, {
          onSuccess: (start) => {
            checkoutKey.renew();
            onCheckout({ start, title: `Pay ${money(total)}` });
          },
          onError: checkoutKey.settle,
        })}>{checkout.isPending ? "Starting…" : method ? "Pay another way" : `Pay ${money(total)}`}</Button>
      </div>
      {!method && data.savesMethods && (
        <label className="mt-3 flex items-start gap-2 text-[13px]">
          <Checkbox checked={saveMethod} onChange={(event) => setSaveMethod(event.target.checked)} className="mt-0.5 shrink-0" />
          <span>Save this payment method for the project's later payments. <span className="text-muted">{SAVE_METHOD_STATEMENT}</span></span>
        </label>
      )}
      {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error.message}</p>}
    </Card>
  );
}

function Methods({ projectId, data }: { projectId: string; data: ClientPayments }) {
  const remove = useRemoveMethod(projectId);
  return (
    <Section title="Saved payment methods">
      <Card>
        <ul className="divide-y divide-line">
          {data.methods.map((method) => (
            <li key={method.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <span className="flex items-center gap-2"><Dot tone="neutral" />{method.label} <span className="text-[13px] text-muted">· saved {relativeTime(method.createdAt)}</span></span>
              <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate(method.id)}>Remove</Button>
            </li>
          ))}
        </ul>
      </Card>
      <p className="mt-2 px-1 text-[13px] text-muted">Removing a method doesn't release holds already on it; when one of them ends, you're asked to hold it again.</p>
      {remove.error && <p role="alert" className="mt-2 px-1 text-[13px] text-danger">{remove.error.message}</p>}
    </Section>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mt-8">
    <h2 className="mb-2 px-1 font-medium">{title}</h2>
    {children}
  </section>
);
