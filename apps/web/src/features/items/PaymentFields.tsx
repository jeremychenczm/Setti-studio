import { Plus, X } from "lucide-react";
import { allocate, lineAmount, MAX_PAYMENT_NODES, taxOn, toMilli } from "@setti/contracts";
import { formatMoney, formatPercent } from "../../shared/format";
import { Button, Checkbox, Input, Label } from "../../shared/ui";
import { bpsFrom, centsFrom, termsProblem, type Draft, type DraftNode } from "./draft";

/**
 * Sales tax and the payment schedule (decisions 40, 41), worked out with the same money functions as
 * the server: the tax on the line, what the client pays, and each part's share of it.
 */
export function PaymentFields({ draft, onChange, currency, taxRateBps, error }: {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  currency: string;
  taxRateBps: number;
  /** Shown after a save was refused because of the schedule. */
  error?: string;
}) {
  const money = (cents: number) => formatMoney(cents, currency);
  const quantityMilli = draft.rooms.reduce((sum, room) => sum + toMilli(Number(room.quantity) || 0), 0);
  const price = centsFrom(draft.price);
  const line = price === null ? null : lineAmount(price, quantityMilli);
  const tax = line === null ? null : draft.taxable ? taxOn(line, taxRateBps) : 0;
  const total = line === null || tax === null ? null : line + tax;
  const weights = draft.terms.map((node) => bpsFrom(node.percent) ?? 0);
  // Amounts only once the parts add up to 100%: splitting the whole total over 99.99% would show the wrong cents.
  const amounts = total !== null && weights.every((weight) => weight > 0) && weights.reduce((a, b) => a + b, 0) === 10000 ? allocate(total, weights) : null;
  const setNode = (index: number, patch: Partial<DraftNode>) => onChange({ terms: draft.terms.map((node, i) => (i === index ? { ...node, ...patch } : node)) });
  const problem = error ?? (draft.type !== "product" ? termsProblem(draft) : null);

  return (
    <div className="space-y-4">
      <label className="flex items-start gap-2">
        <Checkbox checked={draft.taxable} onChange={(event) => onChange({ taxable: event.target.checked })} className="mt-0.5 shrink-0" />
        <span>
          Charge sales tax <span className="text-muted">({formatPercent(taxRateBps)}{tax ? ` · ${money(tax)}` : ""})</span>
          {draft.taxable && taxRateBps === 0 && <span className="block text-[13px] text-muted">This project's sales tax is 0%. Set the rate in the project's details.</span>}
        </span>
      </label>
      {total !== null && <p className="text-[13px] text-muted">The client pays <span className="font-medium text-ink">{money(total)}</span>{tax ? " including tax" : ""}.</p>}

      <div>
        <Label>Payment</Label>
        {draft.type === "product" ? (
          <p className="text-[13px] text-muted">Paid in full: held on the client's payment method when they approve it, and charged when you order it.</p>
        ) : (
          <>
            <p className="mb-2 text-[13px] text-muted">Collected part by part, when you request each one.</p>
            <ul className="space-y-2">
              {draft.terms.map((node, index) => (
                <li key={node.key ?? `new-${index}`} className="flex items-center gap-2">
                  <Input aria-label="Part name" placeholder="Deposit" maxLength={60} value={node.label} className="min-w-0 flex-1" onChange={(event) => setNode(index, { label: event.target.value })} />
                  <div className="relative w-24 shrink-0">
                    {/* step "any": 33.33% must never block saving; the total is checked instead. */}
                    <Input aria-label="Percentage" type="number" min={0} max={100} step="any" inputMode="decimal" value={node.percent} className="pr-7" onChange={(event) => setNode(index, { percent: event.target.value })} />
                    <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted">%</span>
                  </div>
                  <span className="hidden w-24 shrink-0 text-right text-[13px] tabular-nums text-muted sm:block">{amounts ? money(amounts[index]!) : ""}</span>
                  <button type="button" aria-label={`Remove ${node.label || "this part"}`} disabled={draft.terms.length === 1}
                    onClick={() => onChange({ terms: draft.terms.filter((_, i) => i !== index) })}
                    className="rounded-ui p-1.5 text-muted hover:bg-canvas disabled:invisible">
                    <X size={16} />
                  </button>
                </li>
              ))}
            </ul>
            {draft.terms.length < MAX_PAYMENT_NODES && (
              <Button size="sm" variant="ghost" className="mt-2" onClick={() => onChange({ terms: [...draft.terms, { label: "", percent: "" }] })}>
                <Plus size={14} />
                Add a part
              </Button>
            )}
            {problem && <p role="alert" className={`mt-2 text-[13px] ${error ? "text-danger" : "text-warning"}`}>{problem}</p>}
          </>
        )}
      </div>
    </div>
  );
}
