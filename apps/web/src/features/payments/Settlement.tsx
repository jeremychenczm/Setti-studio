import { useState } from "react";
import type { KeptReason, SettledStep, SettlementPart, SettlementPreview, SettlementRecord } from "@setti/contracts";
import { Button, Card, Dialog, Dot, Field, Input, Select, type Tone } from "../../shared/ui";
import { useActionKey, useRetrySettlement, useSettle, useSettlement } from "./api";
import { centsFromTyped } from "./amounts";

/*
 * Settling changes after payment (M5): the studio sees what settling the latest signed version does to
 * each part and settles it in one go; both sides then read what happened, part by part.
 */

type Money = (cents: number) => string;
type RecordPart = SettlementRecord["parts"][number];

const KEPT: Array<[KeptReason, string]> = [["restocking_fee", "Restocking fee"], ["non_refundable_deposit", "Non-refundable deposit"], ["other", "Something else"]];
/** " (restocking fee)"; nothing for "Something else", which reads oddly in a sentence. */
const keptNote = (reason: KeptReason | null) => {
  const label = reason && reason !== "other" ? KEPT.find(([value]) => value === reason)?.[1] : undefined;
  return label ? ` (${label.toLowerCase()})` : "";
};
const partKey = (part: { itemId: string; nodeKey: string }) => `${part.itemId}:${part.nodeKey}`;

/** What one step does, said before it happens (the studio's preview). */
function planned(step: SettlementPart["steps"][number], part: SettlementPart, money: Money) {
  switch (step.kind) {
    case "release": return part.dueAfter ? `Release the ${money(step.amount)} hold; your client is asked to hold ${money(part.dueAfter)}` : `Release the ${money(step.amount)} hold`;
    case "limit": return `Keep the ${money(part.held)} hold; charge at most ${money(step.amount)}`;
    case "rehold": return `Hold ${money(step.amount)} instead, with the same payment method`;
    case "refund": return `Refund ${money(step.amount)}`;
    case "collect": return `Ask for ${money(step.amount)} more`;
  }
}

/** What one step did, for either side. A client isn't shown the provider's reasons, only that the studio is on it. */
function happened(step: SettledStep, part: RecordPart, money: Money, side: "studio" | "client") {
  const you = side === "client";
  if (step.kind === "refund" && step.kept) return `${you ? "The studio kept" : "Kept"} ${money(step.kept)}${keptNote(step.keptReason)}`;
  const done = step.status === "done";
  const text = {
    release: done ? `${money(step.amount)} hold released${part.target ? `; ${you ? "you're" : "your client is"} asked to hold ${money(part.target)}` : ""}` : `Release the ${money(step.amount)} hold`,
    limit: you ? `At most ${money(step.amount)} is charged from your hold` : `Charge at most ${money(step.amount)} from the hold`,
    rehold: done ? `Now holding ${money(step.amount)}` : `Move the hold to ${money(step.amount)}`,
    refund: done ? `Refunded ${money(step.amount)}` : `Refund ${money(step.amount)}`,
    collect: step.status === "not_needed" ? `${money(step.amount)} more asked for` : `${money(step.amount)} more ${step.paid ? "paid" : "requested"}`,
  }[step.kind];
  switch (step.status) {
    case "moving": return `${text} · in progress`;
    case "waiting": return `${text} · waiting for ${you ? "your" : "your client's"} approval`;
    case "failed": return you ? `${text} · the studio is following up` : `${text} · didn't go through${step.failure ? `: ${step.failure}` : ""}`;
    case "not_needed": return `${text} · ${step.kind === "collect" ? "withdrawn when a newer version was signed" : "not needed any more"}`;
    default: return text;
  }
}

const TONE: Record<SettledStep["status"], Tone> = { done: "success", moving: "info", waiting: "warning", failed: "danger", retried: "neutral", not_needed: "neutral" };

/** One settlement's parts and what happened to each; tried-again steps are left out (their replacement is shown). */
function RecordParts({ settlement, money, side }: { settlement: SettlementRecord; money: Money; side: "studio" | "client" }) {
  return (
    <ul className="divide-y divide-line">
      {settlement.parts.map((part) => (
        <li key={partKey(part)} className="px-4 py-3">
          <p className="[overflow-wrap:anywhere]">
            <span className="font-medium">{part.itemName}</span><span className="text-muted"> · {part.label}</span>
            <span className="text-muted tabular-nums"> · {money(part.before.amount)} → {part.target ? money(part.target) : "removed"}</span>
          </p>
          {part.steps.filter((step) => step.status !== "retried").map((step, index) => (
            <p key={index} className="mt-0.5 flex items-center gap-1.5 text-[13px] [overflow-wrap:anywhere]">
              <Dot tone={TONE[step.status]} />{happened(step, part, money, side)}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

const STATUS: Record<SettlementRecord["status"], string> = { settling: "In progress", settled: "Settled", superseded: "Replaced by a newer version" };
const day = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });

/** Settlements so far, newest first: the record both sides keep. */
export function SettlementHistory({ settlements, money, side }: { settlements: SettlementRecord[]; money: Money; side: "studio" | "client" }) {
  if (!settlements.length) return null;
  return (
    <section className="mt-8">
      <h2 className="mb-2 px-1 font-medium">{side === "client" ? "Changes after payment" : "Settlements"}</h2>
      <div className="space-y-3">
        {settlements.map((settlement) => (
          <Card key={settlement.id}>
            <p className="border-b border-line px-4 py-2 text-[13px] text-muted">
              Changes from version {settlement.version} · {STATUS[settlement.status]}{settlement.settledAt ? ` ${day.format(new Date(settlement.settledAt))}` : ""}
            </p>
            <RecordParts settlement={settlement} money={money} side={side} />
          </Card>
        ))}
      </div>
    </section>
  );
}

/**
 * The studio's settle card: shown while the latest signed version has parts to settle, or its settlement
 * is still going (steps out with the provider, or refused and waiting to be tried again).
 */
export function SettlementPanel({ projectId, money }: { projectId: string; money: Money }) {
  const query = useSettlement(projectId);
  const retry = useRetrySettlement(projectId);
  const retryKey = useActionKey();
  const [settling, setSettling] = useState(false);
  const data = query.data;
  if (!data) return null;
  const current = data.settlements[0]?.version === data.version && data.settlements[0]?.status === "settling" ? data.settlements[0] : null;

  if (current) {
    const steps = current.parts.flatMap((part) => part.steps);
    const failed = steps.filter((step) => step.status === "failed");
    // Say what's being waited for: the client approving a new hold, or the provider.
    const status = failed.length
      ? `${failed.length} ${failed.length === 1 ? "step" : "steps"} didn't go through. Try again${failed.some((step) => step.kind === "rehold") ? ", or your client can hold the new amount from their payments page" : ""}.`
      : steps.some((step) => step.status === "waiting") ? "Waiting for your client to approve the new hold. This updates by itself." : "Waiting for the payment provider. This updates by itself.";
    return (
      <Card className="mb-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <p className="font-medium">Settling changes from version {current.version}</p>
            <p className="text-[13px] text-muted">{status}</p>
          </div>
          {failed.length > 0 && (
            <Button variant="primary" disabled={retry.isPending || !!data.blocked} onClick={() => retry.mutate({ key: retryKey.key }, { onSuccess: retryKey.renew, onError: retryKey.settle })}>
              {retry.isPending ? "Trying again…" : "Try again"}
            </Button>
          )}
        </div>
        <RecordParts settlement={current} money={money} side="studio" />
        {(retry.error || data.blocked) && <p role="alert" className="border-t border-line px-4 py-2 text-[13px] text-danger">{retry.error?.message ?? data.blocked}</p>}
      </Card>
    );
  }

  if (!data.parts.length) return null;
  const { refund, release, collect } = data.totals;
  const totals = [refund && `refund ${money(refund)}`, release && `release ${money(release)} of holds`, collect && `ask for ${money(collect)} more`].filter(Boolean).join(", ");
  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <p className="font-medium">Settle changes from version {data.version}</p>
          <p className="text-[13px] text-muted">Your client signed changes to parts they'd already paid or held for.{totals ? ` Settling will ${totals}.` : ""}</p>
        </div>
        <Button variant="primary" disabled={!!data.blocked} onClick={() => setSettling(true)}>Settle…</Button>
      </div>
      <ul className="divide-y divide-line">
        {data.parts.map((part) => (
          <li key={partKey(part)} className="px-4 py-3">
            <p className="[overflow-wrap:anywhere]">
              <span className="font-medium">{part.itemName}</span><span className="text-muted"> · {part.label}</span>
              <span className="text-muted tabular-nums"> · {money(part.before.amount)} in version {part.before.version} → {part.target ? money(part.target) : "removed"}</span>
            </p>
            {part.steps.map((step) => <p key={step.kind} className="mt-0.5 text-[13px]">{planned(step, part, money)}</p>)}
          </li>
        ))}
      </ul>
      {data.blocked && <p role="status" className="border-t border-line px-4 py-2 text-[13px] text-muted">{data.blocked}</p>}
      {settling && <SettleDialog projectId={projectId} preview={data} money={money} onClose={() => setSettling(false)} />}
    </Card>
  );
}

/**
 * Confirm settling, with a chance to refund less where the studio keeps part (decision 59: a restocking
 * fee, a deposit that isn't refundable). Keeping part needs a reason, and is never refunded later.
 */
function SettleDialog({ projectId, preview, money, onClose }: { projectId: string; preview: SettlementPreview; money: Money; onClose: () => void }) {
  const settle = useSettle(projectId);
  const action = useActionKey();
  const refunds = preview.parts.flatMap((part) => part.steps.filter((step) => step.kind === "refund").map((step) => ({ part, most: step.amount })));
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(refunds.map(({ part, most }) => [partKey(part), (most / 100).toFixed(2)])));
  const [reasons, setReasons] = useState<Record<string, KeptReason | "">>({});

  const rows = refunds.map(({ part, most }) => {
    const key = partKey(part);
    const cents = centsFromTyped(typed[key] ?? "");
    const inRange = cents !== null && cents <= most;
    const kept = inRange ? most - cents : 0;
    return { part, most, key, cents, inRange, kept, reason: reasons[key] ?? "" };
  });
  const valid = rows.every((row) => row.inRange && (!row.kept || row.reason));
  const submit = () => {
    const keep = rows.filter((row) => row.kept > 0).map((row) => ({ itemId: row.part.itemId, nodeKey: row.part.nodeKey, amount: row.kept, reason: row.reason as KeptReason }));
    settle.mutate({ body: { fingerprint: preview.fingerprint, keep }, key: action.key }, { onSuccess: onClose, onError: action.settle });
  };

  return (
    <Dialog title={`Settle changes from version ${preview.version}`} onClose={onClose} footer={(
      <>
        {settle.error && <p role="alert" className="mr-auto self-center text-[13px] text-danger">{settle.error.message}</p>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!valid || settle.isPending} onClick={submit}>{settle.isPending ? "Settling…" : "Settle"}</Button>
      </>
    )}>
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (valid) submit();
      }}>
        <p className="text-muted">
          Refunds go back to your client's payment method, holds are released or changed, and your client is asked for anything more. This can't be undone.
        </p>
        {rows.map((row) => (
          <div key={row.key} className="space-y-2">
            <Field label={`Refund for ${row.part.itemName} · ${row.part.label}`} error={row.inRange ? undefined : `Enter an amount from ${money(0)} to ${money(row.most)}.`}>
              <Input type="text" inputMode="decimal" autoComplete="off" value={typed[row.key] ?? ""} onChange={(event) => setTyped({ ...typed, [row.key]: event.target.value })} />
            </Field>
            {row.kept > 0 && (
              <Field label={`Why you keep ${money(row.kept)}`} error={row.reason ? undefined : "Choose a reason. What you keep isn't refunded now or later."}>
                <Select value={row.reason} onChange={(event) => setReasons({ ...reasons, [row.key]: event.target.value as KeptReason })}>
                  <option value="">Choose…</option>
                  {KEPT.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </Select>
              </Field>
            )}
          </div>
        ))}
      </form>
    </Dialog>
  );
}

/** The studio's record of past settlements (the one still going shows in the panel instead). */
export function StudioSettlementHistory({ projectId, money }: { projectId: string; money: Money }) {
  const { data } = useSettlement(projectId);
  if (!data) return null;
  return <SettlementHistory settlements={data.settlements.filter((settlement) => !(settlement.status === "settling" && settlement.version === data.version))} money={money} side="studio" />;
}
