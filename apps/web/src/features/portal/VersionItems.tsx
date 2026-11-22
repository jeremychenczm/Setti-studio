import { useState, type ReactNode } from "react";
import { ImageOff } from "lucide-react";
import type { Decision, Snapshot, SnapshotItem, Version } from "@setti/contracts";
import { formatMoney, formatPercent, formatQuantity } from "../../shared/format";
import { TYPES } from "../../shared/itemTypes";
import { Card, Dot } from "../../shared/ui";

/** The items of a version exactly as sent: picture, name, where they go, price. `aside` adds a decision column. */
export function VersionItems({ snapshot, imageUrl, aside }: {
  snapshot: Snapshot;
  imageUrl: (position: number) => string;
  aside?: (item: SnapshotItem) => ReactNode;
}) {
  const money = (cents: number) => formatMoney(cents, snapshot.currency);
  return (
    <Card>
      <ul className="divide-y divide-line">
        {snapshot.items.map((item) => (
          <li key={item.itemId} id={`item-${item.itemId}`} className="flex flex-wrap items-start gap-3 px-4 py-4 lg:flex-nowrap">
            {item.images[0] ? (
              <img src={imageUrl(item.images[0].position)} alt="" className="h-16 w-16 shrink-0 rounded-ui border border-line object-cover" />
            ) : (
              <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-ui border border-line bg-canvas text-muted"><ImageOff size={16} /></span>
            )}
            <div className="min-w-0 flex-1">
              <p className="font-medium [overflow-wrap:anywhere]">
                {item.name}
                {item.change && snapshot.basedOn !== null && <ChangeTag change={item.change} basedOn={snapshot.basedOn} />}
              </p>
              <p className="mt-0.5 flex items-center gap-1.5 text-[13px] text-muted">
                <Dot tone={TYPES[item.type].tone} />
                <span className="text-ink">{TYPES[item.type].label}</span>
                <span>· {formatQuantity(item.quantity)} {item.unit} × {money(item.unitPrice)}</span>
              </p>
              {item.rooms.some((room) => room.name) && (
                <p className="mt-0.5 text-[13px] text-muted">{item.rooms.map((room) => `${room.name ?? "No room"} ${formatQuantity(room.quantity)}`).join(" · ")}</p>
              )}
              <Details text={[item.description, ...Object.values(item.details), ...item.specs.map((spec) => `${spec.label}: ${spec.value}`)].filter(Boolean).join(" · ")} />
              <p className="mt-1 tabular-nums">
                <span className="font-medium">{money(item.total)}</span>
                {item.tax > 0 && <span className="text-[13px] text-muted"> including {money(item.tax)} tax</span>}
              </p>
              <PaymentLine payment={item.payment} money={money} />
            </div>
            {aside && <div className="w-full lg:w-64 lg:shrink-0">{aside(item)}</div>}
          </li>
        ))}
      </ul>
      {snapshot.tax > 0 && (
        <dl className="flex flex-wrap justify-end gap-x-5 gap-y-1 border-t border-line px-4 py-3 text-[13px] tabular-nums">
          <div><dt className="inline text-muted">Subtotal </dt><dd className="inline">{money(snapshot.subtotal)}</dd></div>
          <div><dt className="inline text-muted">Tax </dt><dd className="inline">{money(snapshot.tax)}</dd></div>
          <div><dt className="inline text-muted">Total </dt><dd className="inline font-medium">{money(snapshot.total)}</dd></div>
        </dl>
      )}
      {snapshot.removed.length > 0 && (
        <div className="border-t border-line px-4 py-3 text-[13px] text-muted">
          <p className="font-medium text-ink">Removed since version {snapshot.basedOn}</p>
          {snapshot.removed.map((item) => <p key={item.itemId}>{item.name} · was {money(item.total)}</p>)}
        </div>
      )}
    </Card>
  );
}

/** How the item is paid: a product's hold, or the parts of its schedule. Versions sent before payments have none. */
function PaymentLine({ payment, money }: { payment: SnapshotItem["payment"]; money: (cents: number) => string }) {
  if (!payment) return null;
  const text = payment.method === "hold"
    ? "Paid in full: held after signing, charged when it's ordered."
    : payment.nodes.length === 1
      ? `${payment.nodes[0]!.label}: paid when the studio requests it.`
      : `Paid in parts as the studio requests them: ${payment.nodes.map((node) => `${node.label} ${formatPercent(node.percentBps)} (${money(node.amount)})`).join(" · ")}`;
  return <p className="mt-0.5 text-[13px] text-muted [overflow-wrap:anywhere]">{text}</p>;
}

/** How an item compares with the last signed version, so the client knows where to look. */
function ChangeTag({ change, basedOn }: { change: NonNullable<SnapshotItem["change"]>; basedOn: number }) {
  const label = change === "new" ? "New" : change === "changed" ? `Changed since version ${basedOn}` : `Same as version ${basedOn}`;
  return <span className={`ml-2 align-middle text-[12px] font-normal ${change === "same" ? "text-muted" : "text-warning"}`}>{label}</span>;
}

export const approvedTotal = (version: Pick<Version, "snapshot" | "decisions">) => {
  const approved = new Set(version.decisions.filter((decision) => decision.decision === "approved").map((decision) => decision.itemId));
  return version.snapshot.items.filter((item) => approved.has(item.itemId)).reduce((sum, item) => sum + item.total, 0);
};

export function DecisionBadge({ decision }: { decision: Decision | undefined }) {
  if (!decision) return <p className="text-[13px] text-muted">Not decided</p>;
  return (
    <div className="text-[13px]">
      <p className="flex items-center gap-1.5 font-medium">
        <Dot tone={decision.decision === "approved" ? "success" : "danger"} />
        {decision.decision === "approved" ? "Approved" : "Rejected"}
      </p>
      {decision.comment && <p className="mt-0.5 text-muted [overflow-wrap:anywhere]">“{decision.comment}”</p>}
      {decision.carriedFrom !== null && <p className="mt-0.5 text-muted">Carried over from version {decision.carriedFrom}</p>}
    </div>
  );
}

/** A signed version: what was approved, by whom, when, and the hashes that seal it. */
export function Receipt({ version, imageUrl }: { version: Version; imageUrl: (position: number) => string }) {
  const signature = version.signature!;
  const byItem = new Map(signature.decisions.map((decision) => [decision.itemId, decision]));
  const money = (cents: number) => formatMoney(cents, version.snapshot.currency);
  const signedOn = new Intl.DateTimeFormat("en", { dateStyle: "long", timeStyle: "short" }).format(new Date(signature.signedAt));
  return (
    <>
      <Card className="mb-6 p-5">
        <p className="text-[13px] text-muted">Signed</p>
        <p className="mt-1 text-[18px] font-semibold">{signature.name}</p>
        <p className="mt-1 text-muted">{signedOn} · {signature.accountEmail}{signature.invitedEmail.toLowerCase() !== signature.accountEmail.toLowerCase() && ` (invited as ${signature.invitedEmail})`}</p>
        <p className="mt-3 [overflow-wrap:anywhere]">“{signature.statement}”</p>
        <dl className="mt-4 grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-2">
          <div><dt className="inline text-muted">Approved total </dt><dd className="inline font-medium">{money(approvedTotal(version))}</dd></div>
          <div><dt className="inline text-muted">Version total </dt><dd className="inline">{money(version.total)}</dd></div>
        </dl>
        <dl className="mt-4 space-y-1 font-mono text-[11px] text-muted [overflow-wrap:anywhere]">
          <div><dt className="inline">Version hash </dt><dd className="inline">{signature.snapshotHash}</dd></div>
          <div><dt className="inline">Receipt hash </dt><dd className="inline">{signature.receiptHash}</dd></div>
          <div><dt className="inline">Signed from </dt><dd className="inline">{signature.ip} · {signature.userAgent}</dd></div>
        </dl>
      </Card>
      <VersionItems snapshot={version.snapshot} imageUrl={imageUrl} aside={(item) => <DecisionBadge decision={byItem.get(item.itemId)} />} />
    </>
  );
}

/** An item's description, details and specs; long ones fold to three lines (a page read can bring a lot of text). */
function Details({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  const long = text.length > 240;
  return (
    <div className="mt-1 text-[13px] text-muted">
      <p className={`[overflow-wrap:anywhere] ${long && !open ? "line-clamp-3" : ""}`}>{text}</p>
      {long && <button type="button" className="mt-0.5 text-ink underline" onClick={() => setOpen(!open)}>{open ? "Less" : "More"}</button>}
    </div>
  );
}
