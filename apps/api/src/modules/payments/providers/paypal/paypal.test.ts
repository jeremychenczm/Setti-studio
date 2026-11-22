import { describe, expect, it } from "vitest";
import type { CallContext } from "../provider.js";
import { classify, fromValue, toValue } from "./http.js";
import { PayPalProvider } from "./index.js";

/*
 * The adapter against PayPal answers shaped like the ones the old app recorded in Sandbox (setti-app
 * probes/recorded: P6 setup tokens, P7 vault holds and captures), with no network and no money.
 */

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;
interface Sent { method: string; path: string; headers: Record<string, string>; body: Record<string, unknown> | null }

/** A fetch that answers from a script, keyed "METHOD /path", and remembers every request. */
function fakeFetch(script: Record<string, Reply | Reply[]>) {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    const method = init.method ?? "GET";
    sent.push({ method, path, headers: init.headers as Record<string, string>, body: typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : null });
    if (path === "/v1/oauth2/token") return Response.json({ access_token: "token", expires_in: 3600 });
    const entry = script[`${method} ${path}`];
    const reply = Array.isArray(entry) ? entry.shift() : entry;
    if (!reply) throw new Error(`unexpected ${method} ${path}`);
    if (reply instanceof Error) throw reply;
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status, headers: { "paypal-debug-id": "debug-1", ...reply.headers } });
  }) as typeof fetch;
  return { fetchImpl, sent, calls: () => sent.filter((request) => request.path !== "/v1/oauth2/token") };
}

const provider = (script: Record<string, Reply | Reply[]>) => {
  const http = fakeFetch(script);
  return { paypal: new PayPalProvider({ clientId: "id", clientSecret: "secret", fetch: http.fetchImpl }), ...http };
};
const ctx: CallContext = { payee: null, idempotencyKey: "op-1", reference: "op-1", currency: "USD" };
const links = { returnUrl: "https://setti.test/back", cancelUrl: "https://setti.test/cancel" };

const authorization = (status = "CREATED") => ({ id: "AUTH-1", status, amount: { currency_code: "USD", value: "1234.56" }, expiration_time: "2026-12-20T00:50:51Z" });
const capture = (status = "COMPLETED", value = "50.00") => ({
  id: "CAP-1", status, amount: { currency_code: "USD", value },
  seller_receivable_breakdown: { gross_amount: { currency_code: "USD", value }, paypal_fee: { currency_code: "USD", value: "2.00" }, net_amount: { currency_code: "USD", value: "48.00" } },
});

describe("PayPal adapter", () => {
  it("writes and reads amounts as PayPal does", () => {
    expect([toValue(123456), toValue(5), toValue(100), toValue(0)]).toEqual(["1234.56", "0.05", "1.00", "0.00"]);
    expect([fromValue("1234.56"), fromValue("0.05"), fromValue("19.99"), fromValue(undefined)]).toEqual([123456, 5, 1999, undefined]);
  });

  it("refuses to start against anything but the Sandbox", () => {
    expect(() => new PayPalProvider({ clientId: "id", clientSecret: "secret", baseUrl: "https://api-m.paypal.com" })).toThrow(/Sandbox/);
  });

  it("sorts failures into rejected, unknown and retryable", () => {
    expect(classify(422, { name: "UNPROCESSABLE_ENTITY", details: [{ issue: "INSTRUMENT_DECLINED", description: "Declined." }] })).toEqual({ kind: "rejected", code: "INSTRUMENT_DECLINED", message: "Declined." });
    expect(classify(400, { name: "INVALID_REQUEST" }).kind).toBe("rejected");
    expect([classify(500, {}).kind, classify(503, null).kind, classify(408, null).kind, classify(409, null).kind]).toEqual(["unknown", "unknown", "unknown", "unknown"]);
    expect(classify(429, null).kind).toBe("retryable");
    expect([classify(null, null, "ECONNREFUSED").kind, classify(null, null, "ENOTFOUND").kind]).toEqual(["retryable", "retryable"]);
    expect([classify(null, null, "ECONNRESET").kind, classify(null, null).kind]).toEqual(["unknown", "unknown"]); // sent, maybe acted on
  });

  it("saves PayPal through a setup token the buyer approves, then a payment token", async () => {
    const { paypal, calls } = provider({
      "POST /v3/vault/setup-tokens": { status: 201, body: { id: "SETUP-1", status: "PAYER_ACTION_REQUIRED", links: [{ rel: "approve", href: "https://www.sandbox.paypal.com/agreements/approve?approval_session_id=SETUP-1" }] } },
      "GET /v3/vault/setup-tokens/SETUP-1": [{ status: 200, body: { id: "SETUP-1", status: "PAYER_ACTION_REQUIRED", links: [{ rel: "approve", href: "https://approve" }] } }, { status: 200, body: { id: "SETUP-1", status: "APPROVED" } }],
      "POST /v3/vault/payment-tokens": { status: 201, body: { id: "TOKEN-1", payment_source: { paypal: { email_address: "emma@example.com" } } } },
    });
    const started = await paypal.startSaveMethod({ ...ctx, idempotencyKey: "op-1:start" }, links);
    expect(started).toEqual({ kind: "done", reported: { status: "needs_buyer", checkoutRef: "SETUP-1", buyerData: { approveUrl: "https://www.sandbox.paypal.com/agreements/approve?approval_session_id=SETUP-1", setupToken: "SETUP-1" } } });
    expect(calls()[0]!.headers["paypal-request-id"]).toBe("op-1:start");
    expect(calls()[0]!.body).toMatchObject({ payment_source: { paypal: { usage_type: "MERCHANT", experience_context: { return_url: links.returnUrl, cancel_url: links.cancelUrl } } } });

    expect((await paypal.finishSaveMethod(ctx, "SETUP-1"))).toMatchObject({ kind: "done", reported: { status: "needs_buyer" } }); // not approved yet
    expect(await paypal.finishSaveMethod(ctx, "SETUP-1")).toEqual({ kind: "done", reported: { status: "succeeded", ref: "TOKEN-1", method: { token: "paypal:TOKEN-1", kind: "wallet", label: "PayPal · e•••@example.com" } } });
  });

  it("holds with a saved method as an order PayPal completes at once, keyed and referenced by the operation", async () => {
    const { paypal, calls } = provider({ "POST /v2/checkout/orders": { status: 201, body: { id: "ORDER-1", status: "COMPLETED", purchase_units: [{ payments: { authorizations: [authorization()] } }] } } });
    const outcome = await paypal.hold(ctx, "paypal:TOKEN-1", 123456, "Sofa · Full payment", links);
    expect(outcome).toEqual({ kind: "done", reported: { status: "succeeded", ref: "AUTH-1", amount: 123456, expiresAt: new Date("2026-12-20T00:50:51Z"), checkoutRef: "ORDER-1" } });
    const [order] = calls();
    expect(order!.headers["paypal-request-id"]).toBe("op-1");
    expect(order!.body).toMatchObject({
      intent: "AUTHORIZE",
      purchase_units: [{ custom_id: "op-1", invoice_id: "op-1", amount: { currency_code: "USD", value: "1234.56" } }],
      payment_source: { paypal: { vault_id: "TOKEN-1", stored_credential: { payment_initiator: "MERCHANT" } } },
    });
    // A saved card goes in the card slot.
    const card = provider({ "POST /v2/checkout/orders": { status: 201, body: { id: "ORDER-2", status: "COMPLETED", purchase_units: [{ payments: { authorizations: [authorization()] } }] } } });
    await card.paypal.hold(ctx, "card:TOKEN-2", 100, "x", links);
    expect(card.calls()[0]!.body).toMatchObject({ payment_source: { card: { vault_id: "TOKEN-2" } } });
  });

  it("hands a hold that needs the buyer back with the link to send them to", async () => {
    const { paypal } = provider({ "POST /v2/checkout/orders": { status: 201, body: { id: "ORDER-1", status: "PAYER_ACTION_REQUIRED", links: [{ rel: "payer-action", href: "https://www.sandbox.paypal.com/checkoutnow?token=ORDER-1" }] } } });
    expect(await paypal.hold(ctx, "paypal:TOKEN-1", 1000, "x", links)).toEqual({ kind: "done", reported: { status: "needs_buyer", checkoutRef: "ORDER-1", buyerData: { approveUrl: "https://www.sandbox.paypal.com/checkoutnow?token=ORDER-1", orderId: "ORDER-1" } } });
  });

  it("finishes an approved checkout, and keeps the method PayPal saved with it", async () => {
    const { paypal, calls } = provider({
      "GET /v2/checkout/orders/ORDER-1": [{ status: 200, body: { id: "ORDER-1", status: "PAYER_ACTION_REQUIRED", links: [{ rel: "payer-action", href: "https://pay" }] } }, { status: 200, body: { id: "ORDER-1", status: "APPROVED" } }],
      "POST /v2/checkout/orders/ORDER-1/capture": { status: 201, body: {
        id: "ORDER-1", status: "COMPLETED", purchase_units: [{ payments: { captures: [capture()] } }],
        payment_source: { paypal: { email_address: "emma@example.com", attributes: { vault: { id: "TOKEN-9", status: "VAULTED" } } } },
      } },
    });
    expect((await paypal.finishCheckout(ctx, "ORDER-1", "charge")).kind).toBe("done"); // still waiting for the buyer
    const finished = await paypal.finishCheckout({ ...ctx, idempotencyKey: "op-1:finish" }, "ORDER-1", "charge");
    expect(finished).toEqual({ kind: "done", reported: { status: "succeeded", ref: "CAP-1", amount: 5000, fee: 200, net: 4800, checkoutRef: "ORDER-1", method: { token: "paypal:TOKEN-9", kind: "wallet", label: "PayPal · e•••@example.com" } } });
    expect(calls().at(-1)!.headers["paypal-request-id"]).toBe("op-1:finish");
  });

  it("captures in full or less as a final capture, and doesn't count a pending one as paid", async () => {
    const { paypal, calls } = provider({ "POST /v2/payments/authorizations/AUTH-1/capture": [{ status: 201, body: capture("COMPLETED", "900.00") }, { status: 201, body: capture("PENDING", "900.00") }] });
    expect(await paypal.capture(ctx, "AUTH-1", 90000)).toEqual({ kind: "done", reported: { status: "succeeded", ref: "CAP-1", amount: 90000, fee: 200, net: 4800 } });
    expect(calls()[0]!.body).toMatchObject({ amount: { value: "900.00" }, final_capture: true });
    expect(await paypal.capture(ctx, "AUTH-1", 90000)).toMatchObject({ kind: "done", reported: { status: "processing", fee: null, net: null } });
  });

  it("treats releasing a hold that's already voided or expired as released", async () => {
    const { paypal } = provider({
      "POST /v2/payments/authorizations/AUTH-1/void": [{ status: 204 }, { status: 422, body: { name: "UNPROCESSABLE_ENTITY", details: [{ issue: "PREVIOUSLY_VOIDED" }] } }, { status: 422, body: { details: [{ issue: "PREVIOUSLY_CAPTURED" }] } }],
      "GET /v2/payments/authorizations/AUTH-1": [{ status: 200, body: authorization("VOIDED") }, { status: 200, body: authorization("CAPTURED") }],
    });
    expect(await paypal.release(ctx, "AUTH-1")).toEqual({ kind: "done", reported: { status: "succeeded", ref: "AUTH-1" } });
    expect(await paypal.release(ctx, "AUTH-1")).toEqual({ kind: "done", reported: { status: "succeeded", ref: "AUTH-1" } });
    expect(await paypal.release(ctx, "AUTH-1")).toMatchObject({ kind: "rejected", code: "PREVIOUSLY_CAPTURED" });
  });

  it("refunds part of a payment, and looks things up after a lost answer", async () => {
    const { paypal } = provider({
      "POST /v2/payments/captures/CAP-1/refund": { status: 201, body: { id: "REF-1", status: "COMPLETED", amount: { currency_code: "USD", value: "200.00" } } },
      "GET /v2/payments/authorizations/AUTH-1": { status: 200, body: authorization("CREATED") },
      "GET /v2/payments/captures/CAP-404": { status: 404, body: { name: "RESOURCE_NOT_FOUND" } },
    });
    // No fee given back in this answer: null, not 0 (the summary only subtracts what PayPal reports).
    expect(await paypal.refund(ctx, "CAP-1", 20000)).toEqual({ kind: "done", reported: { status: "succeeded", ref: "REF-1", amount: 20000, fee: null } });
    expect(await paypal.lookup("hold", "AUTH-1")).toMatchObject({ kind: "done", reported: { status: "succeeded", ref: "AUTH-1" } });
    expect(await paypal.lookup("payment", "CAP-404")).toMatchObject({ kind: "rejected", code: "NOT_FOUND" });
    expect(await paypal.findByReference()).toBeNull();
  });

  it("never calls an accepted call refused: an unreadable 2xx, or a status it doesn't know, is unknown", async () => {
    const { paypal } = provider({
      "POST /v2/payments/authorizations/AUTH-1/capture": [{ status: 201, body: undefined, headers: {} }, { status: 201, body: capture("SOMETHING_NEW") }, { status: 201, body: capture("DECLINED") }],
    });
    // An empty 201 parses as {}: no status, so not known.
    expect((await paypal.capture(ctx, "AUTH-1", 100)).kind).toBe("unknown");
    expect((await paypal.capture(ctx, "AUTH-1", 100)).kind).toBe("unknown");
    expect(await paypal.capture(ctx, "AUTH-1", 100)).toMatchObject({ kind: "rejected", code: "DECLINED" });
    expect(classify(201, null).kind).toBe("unknown");
  });

  it("treats a failed lookup as not knowing, and gets a new token after a 401", async () => {
    const { paypal, sent } = provider({
      "GET /v2/payments/captures/CAP-1": [{ status: 401, body: { error: "invalid_token" } }, { status: 200, body: capture() }, { status: 500, body: {} }, { status: 403, body: { name: "NOT_AUTHORIZED" } }],
    });
    expect(await paypal.lookup("payment", "CAP-1")).toMatchObject({ kind: "done", reported: { status: "succeeded" } });
    expect(sent.filter((request) => request.path === "/v1/oauth2/token")).toHaveLength(2); // the stale token was dropped
    expect((await paypal.lookup("payment", "CAP-1")).kind).toBe("unknown");
    expect((await paypal.lookup("payment", "CAP-1")).kind).toBe("unknown");
  });

  it("reads the order when a second finish loses the race, instead of calling it refused", async () => {
    const done = { id: "ORDER-1", status: "COMPLETED", purchase_units: [{ payments: { authorizations: [authorization()] } }] };
    const { paypal } = provider({
      "GET /v2/checkout/orders/ORDER-1": [{ status: 200, body: { id: "ORDER-1", status: "APPROVED" } }, { status: 200, body: done }],
      "POST /v2/checkout/orders/ORDER-1/authorize": { status: 422, body: { name: "UNPROCESSABLE_ENTITY", details: [{ issue: "ORDER_ALREADY_AUTHORIZED" }] } },
    });
    expect(await paypal.finishCheckout(ctx, "ORDER-1", "hold")).toMatchObject({ kind: "done", reported: { status: "succeeded", ref: "AUTH-1" } });
  });

  it("exchanges a setup token that's already vaulted with the same request id (a lost answer)", async () => {
    const { paypal, calls } = provider({
      "GET /v3/vault/setup-tokens/SETUP-1": { status: 200, body: { id: "SETUP-1", status: "VAULTED" } },
      "POST /v3/vault/payment-tokens": { status: 201, body: { id: "TOKEN-1", payment_source: { paypal: { email_address: "emma@example.com" } } } },
    });
    expect(await paypal.finishSaveMethod({ ...ctx, idempotencyKey: "op-1:finish" }, "SETUP-1")).toMatchObject({ kind: "done", reported: { status: "succeeded", ref: "TOKEN-1" } });
    expect(calls().at(-1)!.headers["paypal-request-id"]).toBe("op-1:finish");
  });

  it("keeps saved-method tokens and personal details out of the call record", async () => {
    const records: unknown[] = [];
    const http = fakeFetch({ "POST /v3/vault/payment-tokens": { status: 201, body: { id: "TOKEN-SECRET", customer: { id: "CUST" }, payment_source: { paypal: { email_address: "emma@example.com", name: { given_name: "Emma" } } }, links: [{ rel: "self", href: "https://x/v3/vault/payment-tokens/TOKEN-SECRET" }] } } });
    const paypal = new PayPalProvider({ clientId: "id", clientSecret: "secret", fetch: http.fetchImpl, record: async (entry) => void records.push(entry) });
    await paypal.finishSaveMethod(ctx, "SETUP-1").catch(() => undefined);
    const fail = fakeFetch({ "POST /v2/payments/authorizations/AUTH-1/void": { status: 422, body: { name: "UNPROCESSABLE_ENTITY", details: [{ issue: "PREVIOUSLY_CAPTURED" }] } }, "GET /v2/payments/authorizations/AUTH-1": { status: 200, body: authorization("CAPTURED") } });
    await new PayPalProvider({ clientId: "id", clientSecret: "secret", fetch: fail.fetchImpl, record: async (entry) => void records.push(entry) }).release(ctx, "AUTH-1");
    const text = JSON.stringify(records);
    for (const secret of ["TOKEN-SECRET", "CUST", "emma@example.com", "Emma"]) expect(text).not.toContain(secret);
    expect(text).toContain("UNPROCESSABLE_ENTITY"); // an error's own name stays, for whoever reads the record
  });

  it("reports a call that may have reached PayPal as unknown, and one that never left as retryable", async () => {
    const refused = Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const reset = Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } });
    const { paypal } = provider({ "POST /v2/payments/authorizations/AUTH-1/capture": [refused, reset, { status: 502, body: {} }] });
    expect((await paypal.capture(ctx, "AUTH-1", 100)).kind).toBe("retryable");
    expect((await paypal.capture(ctx, "AUTH-1", 100)).kind).toBe("unknown");
    expect((await paypal.capture(ctx, "AUTH-1", 100)).kind).toBe("unknown");
  });
});
