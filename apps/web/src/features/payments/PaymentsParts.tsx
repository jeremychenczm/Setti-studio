import type { ReactNode } from "react";
import type { NodeState, PaymentNode, PaymentOperation } from "@setti/contracts";
import { relativeTime } from "../../shared/format";
import { Card, Dot, type Tone } from "../../shared/ui";

/** How each side names a part's state. The studio sees what to do next; the client sees where their money is. */
const STATE: Record<NodeState, { tone: Tone; studio: string; client: string }> = {
  not_due: { tone: "neutral", studio: "Not due", client: "Not due" },
  due: { tone: "warning", studio: "Waiting for the client's hold", client: "To hold" },
  ready: { tone: "neutral", studio: "Not requested yet", client: "Not requested yet" },
  requested: { tone: "warning", studio: "Requested", client: "Requested" },
  in_progress: { tone: "info", studio: "In progress", client: "In progress" },
  held: { tone: "info", studio: "Held", client: "Held" },
  released: { tone: "neutral", studio: "Released", client: "Released" },
  paid: { tone: "success", studio: "Paid", client: "Paid" },
  refunded: { tone: "neutral", studio: "Refunded", client: "Refunded" },
  changed: { tone: "danger", studio: "Changed since payment", client: "Changed since payment" },
};

const day = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });

/** One line about a part's money: what's held, charged and refunded. */
function moneyLine(node: PaymentNode, money: (cents: number) => string) {
  const parts: string[] = [];
  // The state already says "Held" or "Paid"; the amounts don't repeat it.
  const until = node.holdExpiresAt ? ` until ${day.format(new Date(node.holdExpiresAt))}` : "";
  if (node.held) parts.push(node.state === "held" ? `${money(node.held)}${until}` : `${money(node.held)} held${until}`);
  // A settlement limited what the hold can be charged (M5): say so next to the hold.
  if (node.held && node.chargeable < node.held && node.state === "held") parts.push(`at most ${money(node.chargeable)} charged`);
  if (node.charged) parts.push(node.state === "paid" && !node.refunded ? money(node.charged) : `${money(node.charged)} charged`);
  if (node.refunded) parts.push(`${money(node.refunded)} refunded`);
  // A difference settling asked for, on a part paid before: say how much more.
  if (node.state === "requested" && node.charged && node.requestAmount) parts.push(`${money(node.requestAmount)} more requested`);
  if (!parts.length && node.amount !== null) parts.push(money(node.amount));
  // After a change the client signed: what's owed now, next to what moved before.
  if (node.state === "changed" && node.amount !== null) parts.push(`now ${money(node.amount)}`);
  return parts.join(" · ");
}

/** What the client reads for a part that changed after they paid; the studio's note says what the studio can do. */
const CLIENT_CHANGED = "This changed after you paid. The studio settles the difference with you; you'll see it under Changes after payment.";

/** Each schedule part with its state and money, one line each. `actions` adds the studio's buttons. */
export function PartsList({ nodes, money, side, actions, holds = true }: {
  nodes: PaymentNode[];
  money: (cents: number) => string;
  side: "studio" | "client";
  actions?: (node: PaymentNode) => ReactNode;
  /** False when the provider charges products at once instead of holding them. */
  holds?: boolean;
}) {
  const label = (node: PaymentNode) => (node.state === "due" && !holds ? (side === "studio" ? "Waiting for the client's payment" : "To pay") : STATE[node.state][side]);
  const shown = side === "client" ? nodes.filter((node) => node.state !== "not_due") : nodes;
  return (
    <Card>
      <ul className="divide-y divide-line">
        {shown.map((node) => (
          <li key={`${node.itemId}:${node.nodeKey}`} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="[overflow-wrap:anywhere]"><span className="font-medium">{node.itemName}</span><span className="text-muted"> · {node.label}</span></p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[13px]">
                <span className="flex items-center gap-1.5"><Dot tone={side === "client" && node.state === "changed" ? "warning" : STATE[node.state].tone} />{label(node)}</span>
                <span className="text-muted tabular-nums">{moneyLine(node, money)}</span>
              </p>
              {side === "studio" && node.note && <p className="mt-0.5 text-[13px] text-muted">{node.note}</p>}
              {side === "client" && node.state === "changed" && <p className="mt-0.5 text-[13px] text-muted">{CLIENT_CHANGED}</p>}
            </div>
            {actions && <div className="flex flex-wrap gap-2">{actions(node)}</div>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

const KIND: Record<PaymentOperation["kind"], string> = {
  save_method: "Saved a payment method",
  hold: "Hold",
  charge: "Payment",
  capture: "Charged from hold",
  release: "Hold released",
  refund: "Refund",
};

const STATUS: Partial<Record<PaymentOperation["status"], string>> = {
  pending: "Starting",
  processing: "Processing",
  needs_buyer: "Waiting for approval",
  failed: "Didn't go through",
  unknown: "Checking with the provider",
  needs_review: "Needs checking",
};

/** A renewal and the hold it replaced read as such; so does a hold a settlement moved to a new amount. */
function title(operation: PaymentOperation) {
  if (operation.reason === "renewal") return "Hold renewed";
  if (operation.reason === "renewed") return "Previous hold released";
  if (operation.reason === "settlement" && operation.kind === "hold") return "Hold for the new amount";
  return KIND[operation.kind];
}

/** Every movement of money, newest first. The studio also sees fees and why something failed. */
export function History({ operations, money, side, onNotDone }: {
  operations: PaymentOperation[];
  money: (cents: number) => string;
  side: "studio" | "client";
  /** Studio only: clear an operation under review once the provider's dashboard shows it never happened. */
  onNotDone?: (operationId: string) => void;
}) {
  return (
    <Card>
      <ul className="divide-y divide-line">
        {operations.map((operation) => (
          <li key={operation.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p>
                <span className="font-medium">{title(operation)}</span>
                {STATUS[operation.status] && <span className={operation.status === "failed" ? "text-danger" : "text-muted"}> · {STATUS[operation.status]}</span>}
              </p>
              <p className="mt-0.5 text-[13px] text-muted [overflow-wrap:anywhere]">
                {[...operation.parts.map((part) => `${part.itemName} · ${part.label}`), operation.methodLabel].filter(Boolean).join(" · ")}
              </p>
              {operation.failure && side === "studio" && <p className="mt-0.5 text-[13px] text-danger [overflow-wrap:anywhere]">{operation.failure}</p>}
              {operation.status === "needs_review" && onNotDone && (
                <p className="mt-1 text-[13px] text-muted">
                  Setti couldn't confirm this with the payment provider. Check the provider's dashboard: if it didn't happen there,{" "}
                  <button type="button" className="text-ink underline" onClick={() => onNotDone(operation.id)}>mark it as not done…</button>
                </p>
              )}
            </div>
            <div className="text-right text-[13px]">
              {operation.kind !== "save_method" && <p className="font-medium tabular-nums">{operation.kind === "refund" ? "−" : ""}{money(operation.amount)}</p>}
              {side === "studio" && operation.fee !== null && <p className="text-muted tabular-nums">Fee {money(operation.fee)}</p>}
              <p className="text-muted">{relativeTime(operation.createdAt)}</p>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
