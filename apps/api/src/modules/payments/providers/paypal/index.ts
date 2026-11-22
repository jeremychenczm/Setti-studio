import { ENDED, NOT_FOUND, type CallContext, type Capabilities, type CheckoutOrder, type Lookup, type Outcome, type PaymentProvider, type Reported, type ReturnLinks, type SavedMethodInfo } from "../provider.js";
import { fromValue, link, PayPalHttp, toValue, type Json, type PayPalConfig } from "./http.js";

/*
 * PayPal behind Setti's neutral interface. What the old app proved in Sandbox carries over:
 * - saving PayPal without a purchase is a setup token the buyer approves, exchanged for a payment token (probe P6);
 * - a saved PayPal account or card holds and charges with no buyer step, as an order PayPal completes at once (P7, P12);
 * - holds last 29 days; every capture here is final (decision 53); money calls repeat safely with PayPal-Request-Id.
 * A saved method's token says which kind it is ("paypal:…" or "card:…"), since PayPal wants them in different places.
 */

const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD"] as const;
/** How PayPal says an id doesn't exist; Setti's neutral word for it is NOT_FOUND. */
const MISSING = new Set(["HTTP_404", "RESOURCE_NOT_FOUND", "INVALID_RESOURCE_ID"]);

type Unit = { payments?: { authorizations?: Json[]; captures?: Json[] } };

export class PayPalProvider implements PaymentProvider {
  readonly name = "paypal";
  // PayPal keeps a PayPal-Request-Id 6 hours for orders and 3 hours for the vault; promise the shorter (decision 51).
  readonly capabilities: Capabilities = { hold: { days: 29 }, savedMethods: true, currencies: CURRENCIES, idempotencyHours: 3, lookups: true };
  private readonly http: PayPalHttp;
  private readonly brand: string;

  constructor(private readonly config: PayPalConfig) {
    this.http = new PayPalHttp(config);
    this.brand = config.brandName ?? "Setti";
  }

  checkoutSettings() {
    return { clientId: this.config.clientId, environment: "sandbox" };
  }

  private failed(answer: { ok: false; outcome: Outcome }) {
    return answer.outcome;
  }

  private experience(links: ReturnLinks, userAction: "CONTINUE" | "PAY_NOW") {
    return { brand_name: this.brand, return_url: links.returnUrl, cancel_url: links.cancelUrl, shipping_preference: "NO_SHIPPING", user_action: userAction };
  }

  // ── Saving a method ────────────────────────────────────────────────────────

  async startSaveMethod(ctx: CallContext, links: ReturnLinks): Promise<Outcome> {
    const answer = await this.http.send("create setup token", "POST", "/v3/vault/setup-tokens", {
      requestId: ctx.idempotencyKey, operationId: ctx.reference,
      body: { payment_source: { paypal: {
        description: "Payments for your interior design project", usage_type: "MERCHANT", usage_pattern: "UNSCHEDULED_POSTPAID",
        permit_multiple_payment_tokens: true, experience_context: this.experience(links, "CONTINUE"),
      } } },
    });
    if (!answer.ok) return this.failed(answer);
    return this.setupState(answer.body);
  }

  async finishSaveMethod(ctx: CallContext, setupToken: string): Promise<Outcome> {
    const setup = await this.http.send("get setup token", "GET", `/v3/vault/setup-tokens/${setupToken}`, { operationId: ctx.reference });
    if (!setup.ok) return this.failed(setup);
    if (!["APPROVED", "VAULTED", "TOKENIZED"].includes(setup.body.status as string)) return this.setupState(setup.body);
    const answer = await this.http.send("create payment token", "POST", "/v3/vault/payment-tokens", {
      requestId: ctx.idempotencyKey, operationId: ctx.reference,
      body: { payment_source: { token: { id: setupToken, type: "SETUP_TOKEN" } } },
    });
    if (!answer.ok) return this.failed(answer);
    return { kind: "done", reported: { status: "succeeded", ref: answer.body.id as string, method: savedFrom(answer.body.id as string, answer.body.payment_source as Json) } };
  }

  /** A setup token waiting for the buyer, approved, or gone. */
  private setupState(body: Json): Outcome {
    if (body.status === "PAYER_ACTION_REQUIRED" || body.status === "CREATED") {
      return { kind: "done", reported: { status: "needs_buyer", checkoutRef: body.id as string, buyerData: { approveUrl: link(body, "approve"), setupToken: body.id } } };
    }
    if (body.status === "APPROVED") return { kind: "done", reported: { status: "needs_buyer", checkoutRef: body.id as string, buyerData: {} } };
    return { kind: "rejected", code: String(body.status ?? "SETUP_FAILED"), message: "PayPal didn't save the payment method." };
  }

  // ── Checkouts the buyer approves ───────────────────────────────────────────

  async startCheckout(ctx: CallContext, order: CheckoutOrder, links: ReturnLinks): Promise<Outcome> {
    const answer = await this.http.send("create order", "POST", "/v2/checkout/orders", {
      requestId: ctx.idempotencyKey, operationId: ctx.reference,
      body: {
        intent: order.intent === "hold" ? "AUTHORIZE" : "CAPTURE",
        purchase_units: [this.unit(ctx, order.amount, order.description)],
        payment_source: { paypal: {
          experience_context: this.experience(links, "PAY_NOW"),
          // Probe P11: saving on success works for PayPal and Pay Later buyers alike.
          ...(order.saveMethod && { attributes: { vault: { store_in_vault: "ON_SUCCESS", usage_type: "MERCHANT", usage_pattern: "UNSCHEDULED_POSTPAID", permit_multiple_payment_tokens: true } } }),
        } },
      },
    });
    if (!answer.ok) return this.failed(answer);
    return this.orderState(answer.body, order.intent);
  }

  async finishCheckout(ctx: CallContext, orderId: string, intent: "hold" | "charge"): Promise<Outcome> {
    const order = await this.http.send("get order", "GET", `/v2/checkout/orders/${orderId}`, { operationId: ctx.reference });
    if (!order.ok) return this.failed(order);
    if (order.body.status !== "APPROVED") return this.orderState(order.body, intent);
    const action = intent === "hold" ? "authorize" : "capture";
    const answer = await this.http.send(`${action} order`, "POST", `/v2/checkout/orders/${orderId}/${action}`, { requestId: ctx.idempotencyKey, operationId: ctx.reference, body: {} });
    if (answer.ok) return this.orderState(answer.body, intent);
    // Refused, perhaps because a second finish raced this one and won: what the order says now is the answer.
    if (answer.outcome.kind === "rejected") {
      const now = await this.http.send("get order", "GET", `/v2/checkout/orders/${orderId}`, { operationId: ctx.reference });
      if (now.ok && now.body.status === "COMPLETED") return this.orderState(now.body, intent);
    }
    return answer.outcome;
  }

  /** What an order has become: waiting for the buyer, or a hold or payment (and maybe a saved method). */
  private orderState(body: Json, intent: "hold" | "charge"): Outcome {
    const orderId = body.id as string;
    if (body.status === "PAYER_ACTION_REQUIRED" || body.status === "CREATED" || body.status === "SAVED") {
      return { kind: "done", reported: { status: "needs_buyer", checkoutRef: orderId, buyerData: { approveUrl: link(body, "payer-action") ?? link(body, "approve"), orderId } } };
    }
    if (body.status === "VOIDED") return { kind: "rejected", code: "ORDER_VOIDED", message: "The PayPal order was cancelled." };
    const unit = (body.purchase_units as Unit[] | undefined)?.[0];
    const result = intent === "hold" ? unit?.payments?.authorizations?.[0] : unit?.payments?.captures?.[0];
    if (!result) return { kind: "unknown", message: `PayPal's order ${orderId} is ${String(body.status)} with nothing on it yet.` };
    const outcome = intent === "hold" ? holdState(result) : paymentState(result);
    if (outcome.kind !== "done") return outcome;
    const source = body.payment_source as Json | undefined;
    const vault = vaultOf(source);
    return { kind: "done", reported: { ...outcome.reported, checkoutRef: orderId, ...(vault && { method: vault }) } };
  }

  private unit(ctx: CallContext, amount: number, description: string) {
    // invoice_id is unique per merchant at PayPal: a second order for the same operation is refused there too.
    return { reference_id: "setti", custom_id: ctx.reference, invoice_id: ctx.reference, description: description.slice(0, 127), amount: { currency_code: ctx.currency, value: toValue(amount) } };
  }

  // ── With a saved method, no buyer ──────────────────────────────────────────

  hold(ctx: CallContext, token: string, amount: number, description: string, links: ReturnLinks) {
    return this.saved(ctx, token, amount, description, links, "hold");
  }

  charge(ctx: CallContext, token: string, amount: number, description: string, links: ReturnLinks) {
    return this.saved(ctx, token, amount, description, links, "charge");
  }

  private async saved(ctx: CallContext, token: string, amount: number, description: string, links: ReturnLinks, intent: "hold" | "charge"): Promise<Outcome> {
    const [kind, id] = splitToken(token);
    const stored = { payment_initiator: "MERCHANT", usage: "SUBSEQUENT" };
    const answer = await this.http.send(`create order with saved ${kind}`, "POST", "/v2/checkout/orders", {
      requestId: ctx.idempotencyKey, operationId: ctx.reference,
      body: {
        intent: intent === "hold" ? "AUTHORIZE" : "CAPTURE",
        purchase_units: [this.unit(ctx, amount, description)],
        payment_source: kind === "card"
          ? { card: { vault_id: id, stored_credential: { ...stored, payment_type: "UNSCHEDULED" }, experience_context: { return_url: links.returnUrl, cancel_url: links.cancelUrl } } }
          : { paypal: { vault_id: id, stored_credential: { ...stored, usage_pattern: "UNSCHEDULED_POSTPAID" }, experience_context: this.experience(links, "PAY_NOW") } },
      },
    });
    if (!answer.ok) return this.failed(answer);
    // PayPal normally completes the order on the spot; if it wants the buyer, the order waits for them (needs_buyer).
    if (answer.body.status === "APPROVED") return this.finishCheckout({ ...ctx, idempotencyKey: `${ctx.idempotencyKey}:complete` }, answer.body.id as string, intent);
    return this.orderState(answer.body, intent);
  }

  // ── Money already with PayPal ──────────────────────────────────────────────

  async capture(ctx: CallContext, authorizationId: string, amount: number): Promise<Outcome> {
    const answer = await this.http.send("capture authorization", "POST", `/v2/payments/authorizations/${authorizationId}/capture`, {
      requestId: ctx.idempotencyKey, operationId: ctx.reference,
      body: { amount: { currency_code: ctx.currency, value: toValue(amount) }, final_capture: true, invoice_id: ctx.reference },
    });
    return answer.ok ? paymentState(answer.body) : this.failed(answer);
  }

  async release(ctx: CallContext, authorizationId: string): Promise<Outcome> {
    const answer = await this.http.send("void authorization", "POST", `/v2/payments/authorizations/${authorizationId}/void`, { requestId: ctx.idempotencyKey, operationId: ctx.reference });
    if (answer.ok) return { kind: "done", reported: { status: "succeeded", ref: authorizationId } };
    // Refused because it's already voided or expired: the money is free either way, which is what a release wants.
    if (answer.outcome.kind === "rejected") {
      const now = await this.http.send("get authorization", "GET", `/v2/payments/authorizations/${authorizationId}`, { operationId: ctx.reference });
      if (now.ok && (now.body.status === "VOIDED" || now.body.status === "EXPIRED")) return { kind: "done", reported: { status: "succeeded", ref: authorizationId } };
    }
    return answer.outcome;
  }

  async refund(ctx: CallContext, captureId: string, amount: number): Promise<Outcome> {
    const answer = await this.http.send("refund capture", "POST", `/v2/payments/captures/${captureId}/refund`, {
      requestId: ctx.idempotencyKey, operationId: ctx.reference,
      body: { amount: { currency_code: ctx.currency, value: toValue(amount) }, custom_id: ctx.reference, invoice_id: ctx.reference },
    });
    return answer.ok ? refundState(answer.body) : this.failed(answer);
  }

  async lookup(what: Lookup, ref: string): Promise<Outcome> {
    const path = { hold: `/v2/payments/authorizations/${ref}`, payment: `/v2/payments/captures/${ref}`, refund: `/v2/payments/refunds/${ref}`, checkout: `/v2/checkout/orders/${ref}`, setup: `/v3/vault/setup-tokens/${ref}` }[what];
    const answer = await this.http.send(`get ${what}`, "GET", path);
    if (!answer.ok) {
      if (answer.status === 404 || (answer.outcome.kind === "rejected" && MISSING.has(answer.outcome.code))) return { kind: "rejected", code: NOT_FOUND, message: answer.outcome.message };
      return { kind: "unknown", message: answer.outcome.message };
    }
    if (what === "hold") return holdState(answer.body);
    if (what === "payment") return paymentState(answer.body);
    if (what === "refund") return refundState(answer.body);
    if (what === "setup") return this.setupState(answer.body);
    const intent = answer.body.intent === "AUTHORIZE" ? "hold" : "charge";
    return this.orderState(answer.body, intent);
  }

  /** PayPal can't be searched by Setti's reference right away; a lost call is found by resending within its window instead. */
  async findByReference(): Promise<Outcome | null> {
    return null;
  }

  async deleteMethod(token: string): Promise<Outcome> {
    const answer = await this.http.send("delete payment token", "DELETE", `/v3/vault/payment-tokens/${splitToken(token)[1]}`);
    return answer.ok ? { kind: "done", reported: { status: "succeeded" } } : answer.outcome;
  }
}

// ── Reading PayPal's objects ─────────────────────────────────────────────────

function holdState(authorization: Json): Outcome {
  const status = authorization.status as string;
  const base: Reported = { status: "succeeded", ref: authorization.id as string, amount: fromValue((authorization.amount as Json | undefined)?.value), expiresAt: authorization.expiration_time ? new Date(authorization.expiration_time as string) : null };
  if (status === "CREATED" || status === "CAPTURED" || status === "PARTIALLY_CAPTURED") return { kind: "done", reported: base };
  if (status === "PENDING") return { kind: "done", reported: { ...base, status: "processing" } };
  if (status === "VOIDED" || status === "EXPIRED") return { kind: "rejected", code: ENDED, message: `PayPal's hold is ${status.toLowerCase()}.` };
  if (status === "DENIED") return { kind: "rejected", code: status, message: "PayPal denied the hold." };
  return { kind: "unknown", message: `PayPal reported the hold as ${String(status)}.` };
}

function paymentState(capture: Json): Outcome {
  const status = capture.status as string;
  const breakdown = capture.seller_receivable_breakdown as Json | undefined;
  const fee = fromValue((breakdown?.paypal_fee as Json | undefined)?.value) ?? null;
  const net = fromValue((breakdown?.net_amount as Json | undefined)?.value) ?? null;
  const base: Reported = { status: "succeeded", ref: capture.id as string, amount: fromValue((capture.amount as Json | undefined)?.value), fee, net };
  if (status === "COMPLETED" || status === "REFUNDED" || status === "PARTIALLY_REFUNDED") return { kind: "done", reported: base };
  if (status === "PENDING") return { kind: "done", reported: { ...base, status: "processing", fee: null, net: null } };
  if (status === "DECLINED" || status === "FAILED") return { kind: "rejected", code: status, message: `PayPal's payment was ${status.toLowerCase()}.` };
  return { kind: "unknown", message: `PayPal reported the payment as ${String(status)}.` };
}

function refundState(refund: Json): Outcome {
  const status = refund.status as string;
  // `fee` on a refund is the part of PayPal's fee it gave back (0 in many regions).
  const returned = fromValue(((refund.seller_payable_breakdown as Json | undefined)?.paypal_fee as Json | undefined)?.value) ?? null;
  const base: Reported = { status: "succeeded", ref: refund.id as string, amount: fromValue((refund.amount as Json | undefined)?.value), fee: returned };
  if (status === "COMPLETED") return { kind: "done", reported: base };
  if (status === "PENDING") return { kind: "done", reported: { ...base, status: "processing" } };
  if (status === "FAILED" || status === "CANCELLED") return { kind: "rejected", code: status, message: `PayPal's refund was ${status.toLowerCase()}.` };
  return { kind: "unknown", message: `PayPal reported the refund as ${String(status)}.` };
}

const splitToken = (token: string): ["paypal" | "card", string] => {
  const [kind, id] = token.split(":") as [string, string];
  return [kind === "card" ? "card" : "paypal", id];
};

/** "e•••@example.com" */
const masked = (email: unknown) => (typeof email === "string" && email.includes("@") ? `${email[0]}•••${email.slice(email.indexOf("@"))}` : "PayPal account");

/** A payment token's details, for people. */
function savedFrom(tokenId: string, source: Json | undefined): SavedMethodInfo {
  const card = source?.card as Json | undefined;
  if (card) {
    const brand = String(card.brand ?? "card").toLowerCase();
    return { token: `card:${tokenId}`, kind: "card", label: `${brand.charAt(0).toUpperCase()}${brand.slice(1)} •••• ${String(card.last_digits ?? "")}` };
  }
  return { token: `paypal:${tokenId}`, kind: "wallet", label: `PayPal · ${masked((source?.paypal as Json | undefined)?.email_address)}` };
}

/** A method PayPal saved during a checkout (store_in_vault), if it did. */
function vaultOf(source: Json | undefined): SavedMethodInfo | null {
  for (const kind of ["paypal", "card"] as const) {
    const vault = ((source?.[kind] as Json | undefined)?.attributes as Json | undefined)?.vault as Json | undefined;
    if (vault?.id && vault.status === "VAULTED") return savedFrom(vault.id as string, { [kind]: source![kind] } as Json);
  }
  return null;
}
