import { lineAmount, markupOf, priceFromMarkup, toMilli } from "@setti/contracts";
import { formatMoney } from "../../shared/format";
import { Field, Input } from "../../shared/ui";
import { bpsFrom, centsFrom, dollars, percent, type Draft } from "./draft";
import { hasCost } from "../../shared/itemTypes";

/**
 * Cost, markup and client price, kept in step (decision 15): a new cost keeps the markup and moves the
 * price; a new markup moves the price; a new price moves the markup. Only cost and price are saved.
 * Uses the same money functions as the server.
 */
export function PricingFields({ draft, onChange, currency }: { draft: Draft; onChange: (patch: Partial<Draft>) => void; currency: string }) {
  // Markup only means something on a positive cost: without one it is blank and moves nothing.
  const priced = (cost: string, markup: string) => {
    const costCents = centsFrom(cost);
    const bps = bpsFrom(markup);
    return costCents && bps !== null ? dollars(priceFromMarkup(costCents, bps)) : null;
  };
  const markupFor = (cost: string, price: string) => percent(markupOf(centsFrom(cost), centsFrom(price)));
  const quantityMilli = draft.rooms.reduce((sum, room) => sum + toMilli(Number(room.quantity) || 0), 0);
  const price = centsFrom(draft.price);
  const money = { type: "number", min: 0, step: 0.01, inputMode: "decimal" } as const;

  if (!hasCost(draft.type)) {
    return (
      <div className="grid grid-cols-2 gap-3">
        <Field label={draft.type === "allowance" ? "Budget per unit" : "Client price per unit"}>
          <Input {...money} value={draft.price} onChange={(event) => onChange({ price: event.target.value })} />
        </Field>
        <Total amount={price === null ? null : lineAmount(price, quantityMilli)} currency={currency} />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Field label="Unit cost">
        <Input {...money} value={draft.cost} onChange={(event) => {
          const cost = event.target.value;
          const price = priced(cost, draft.markup) ?? draft.price;
          onChange({ cost, price, markup: centsFrom(cost) ? (draft.markup || markupFor(cost, price)) : "" });
        }} />
      </Field>
      <Field label="Markup (%)">
        {/* step "any": a markup implied by a typed price (33.33%) must never block saving. */}
        <Input type="number" step="any" min={-100} inputMode="decimal" disabled={!centsFrom(draft.cost)} value={draft.markup} onChange={(event) => {
          const markup = event.target.value;
          onChange({ markup, price: priced(draft.cost, markup) ?? draft.price });
        }} />
      </Field>
      <Field label="Client price">
        <Input {...money} value={draft.price} onChange={(event) => {
          const value = event.target.value;
          onChange({ price: value, markup: markupFor(draft.cost, value) });
        }} />
      </Field>
      <Total amount={price === null ? null : lineAmount(price, quantityMilli)} currency={currency} />
    </div>
  );
}

function Total({ amount, currency }: { amount: number | null; currency: string }) {
  return (
    <div>
      <span className="mb-1 block text-[13px] font-medium">Total</span>
      <p className="flex h-9 items-center">{amount === null ? <span className="text-muted">No price yet</span> : formatMoney(amount, currency)}</p>
    </div>
  );
}
