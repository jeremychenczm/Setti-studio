/*
 * Checks the PayPal adapter against the real PayPal Sandbox, the way Setti will use it, with PayPal's
 * Sandbox test card standing in for a buyer. It touches no Setti data, and releases or refunds
 * everything it creates. Not part of `npm test` (it needs the network and Sandbox credentials):
 *
 *   npx tsx --env-file=../../.env scripts/paypal-check.ts        (from apps/api)
 */
import { randomUUID } from "node:crypto";
import type { CallContext, Outcome, Reported } from "../src/modules/payments/providers/provider.js";
import { PayPalProvider } from "../src/modules/payments/providers/paypal/index.js";
import { SANDBOX } from "../src/modules/payments/providers/paypal/http.js";

const { PAYPAL_CLIENT_ID: clientId, PAYPAL_CLIENT_SECRET: clientSecret } = process.env;
if (!clientId || !clientSecret) throw new Error("Set PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET (Sandbox) first.");

/** PayPal's Sandbox Visa that approves (4012…0026 has been refused since 2026-11-17). */
const TEST_CARD = { number: "4500600000000061", expiry: "2030-12", security_code: "123", name: "Setti Sandbox Check" };
const links = { returnUrl: "https://example.com/setti-check/return", cancelUrl: "https://example.com/setti-check/cancel" };
const paypal = new PayPalProvider({ clientId, clientSecret, brandName: "Setti check" });
const context = (): CallContext => {
  const id = randomUUID();
  return { payee: null, idempotencyKey: id, reference: id, currency: "USD" };
};

const rows: string[] = [];
async function step(name: string, run: () => Promise<Outcome>): Promise<Reported> {
  const started = Date.now();
  const outcome = await run();
  const ms = Date.now() - started;
  if (outcome.kind !== "done") {
    rows.push(`✗ ${name} (${ms} ms): ${outcome.kind} ${"code" in outcome ? outcome.code : ""} ${outcome.message}`);
    throw new Error(`${name} failed`);
  }
  const { status, ref, amount, fee, net, expiresAt } = outcome.reported;
  rows.push(`✓ ${name} (${ms} ms): ${status}${ref ? ` ${ref}` : ""}${amount !== undefined ? ` amount ${amount}` : ""}${fee != null ? ` fee ${fee} net ${net}` : ""}${expiresAt ? ` until ${expiresAt.toISOString().slice(0, 10)}` : ""}`);
  return outcome.reported;
}

/** What a buyer does on PayPal's page, done with the test card and "save on success" (as probe P12 did). */
async function approveWithTestCard(orderId: string) {
  const tokenResponse = await fetch(`${SANDBOX}/v1/oauth2/token`, {
    method: "POST", body: "grant_type=client_credentials",
    headers: { authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
  });
  const { access_token: token } = (await tokenResponse.json()) as { access_token: string };
  const response = await fetch(`${SANDBOX}/v2/checkout/orders/${orderId}/confirm-payment-source`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", prefer: "return=representation" },
    body: JSON.stringify({ payment_source: { card: { ...TEST_CARD, attributes: { vault: { store_in_vault: "ON_SUCCESS" } } } } }),
  });
  rows.push(`${response.ok ? "✓" : "✗"} the test card approves the order (${response.status})`);
  if (!response.ok) throw new Error(`confirm-payment-source: ${await response.text()}`);
}

/** Undo steps, registered the moment each thing exists, run newest first, each one reported. */
const cleanup = new Map<string, () => Promise<Outcome>>();
try {
  // 1. A checkout for a hold that saves the method: started by Setti, approved by the "buyer", finished by Setti.
  const checkout = context();
  const started = await step("start a $123.00 hold checkout that saves the method", () => paypal.startCheckout(checkout, { intent: "hold", amount: 12300, description: "Setti Sandbox check", saveMethod: true }, links));
  if (started.status !== "needs_buyer" || !started.checkoutRef) throw new Error("expected the order to wait for the buyer");
  await approveWithTestCard(started.checkoutRef);
  const first = await step("finish it: the hold, and the card saved", () => paypal.finishCheckout({ ...checkout, idempotencyKey: `${checkout.idempotencyKey}:finish` }, started.checkoutRef!, "hold"));
  if (!first.method) throw new Error("PayPal didn't save the card");
  rows.push(`  saved: ${first.method.label} (${first.method.kind})`);
  cleanup.set("delete the saved card", () => paypal.deleteMethod(first.method!.token));
  cleanup.set("release the first hold", () => paypal.release(context(), first.ref!));

  // 2. With the saved card, no buyer: hold, charge part of it (final), refund part, check a repeated key.
  const hold = await step("hold $100.00 with the saved card, no buyer", () => paypal.hold(context(), first.method!.token, 10000, "Setti check hold", links));
  cleanup.set("release the $100.00 hold", () => paypal.release(context(), hold.ref!));
  const captureCall = context();
  const captured = await step("charge $80.00 of it (final capture)", () => paypal.capture(captureCall, hold.ref!, 8000));
  cleanup.delete("release the $100.00 hold"); // the capture was final: nothing is held any more
  cleanup.set("refund what's left of the $80.00", () => paypal.refund(context(), captured.ref!, 6000));
  const again = await step("send the same capture again, same key", () => paypal.capture(captureCall, hold.ref!, 8000));
  rows.push(`  same capture both times: ${again.ref === captured.ref ? "yes" : `NO (${captured.ref} then ${again.ref})`}`);
  await step("refund $20.00 of it", () => paypal.refund(context(), captured.ref!, 2000));
  await step("look up the hold after the capture", () => paypal.lookup("hold", hold.ref!));
  await step("look up the payment", () => paypal.lookup("payment", captured.ref!));

  // 3. Release the first hold; releasing it again counts as released.
  await step("release the first hold", () => paypal.release(context(), first.ref!));
  await step("release it again", () => paypal.release(context(), first.ref!));
  cleanup.delete("release the first hold");

  // 4. Charge the saved card outright, then refund all of it.
  const charged = await step("charge $30.00 with the saved card, no buyer", () => paypal.charge(context(), first.method!.token, 3000, "Setti check charge", links));
  cleanup.set("refund the $30.00", () => paypal.refund(context(), charged.ref!, 3000));
  await step("refund all $30.00", () => paypal.refund(context(), charged.ref!, 3000));
  cleanup.delete("refund the $30.00");

  // 5. Saving PayPal itself needs a real buyer, so only check that the approval link comes back.
  const setup = await step("start saving a PayPal account", () => paypal.startSaveMethod(context(), links));
  rows.push(`  approval link: ${String(setup.buyerData?.approveUrl ?? "missing").slice(0, 60)}…`);
} finally {
  for (const [label, undo] of [...cleanup].reverse()) {
    const outcome = await undo().catch((error: unknown) => ({ kind: "unknown", message: String(error) }) as Outcome);
    rows.push(`${outcome.kind === "done" ? "✓" : "✗"} clean up: ${label}${outcome.kind === "done" ? "" : ` (${outcome.kind}: ${outcome.message})`}`);
  }
  console.log(rows.join("\n"));
}
