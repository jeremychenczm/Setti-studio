import type { Outcome } from "../provider.js";

/*
 * PayPal's REST API over fetch (decision 42): an access token kept until shortly before it expires,
 * every money call sent with its PayPal-Request-Id, and every failure sorted into the outcomes Setti
 * understands. Sandbox only for now.
 */

export const SANDBOX = "https://api-m.sandbox.paypal.com";

/** One HTTP call, for the record (provider_calls). Personal details are blanked before it's kept. */
export interface CallRecord {
  operationId: string | null;
  call: string;
  httpStatus: number | null;
  requestId: string | null;
  debugId: string | null;
  request: unknown;
  response: unknown;
  durationMs: number;
}

export interface PayPalConfig {
  clientId: string;
  clientSecret: string;
  baseUrl?: string;
  /** Shown on PayPal's pages. */
  brandName?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  record?: (entry: CallRecord) => Promise<void>;
}

export type Json = Record<string, unknown>;
export type Answer = { ok: true; status: number; body: Json } | { ok: false; status: number | null; outcome: Exclude<Outcome, { kind: "done" }> };

/** Network errors that mean the request never reached PayPal, so sending it again is safe. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

const PRIVATE = new Set(["email_address", "address", "phone", "birth_date", "number", "security_code", "expiry", "vault_id", "access_token", "payer_id", "account_id", "customer"]);
/**
 * A copy fit for the record: personal details and saved-method tokens blanked. `name` is a person's
 * except at the top of an error (PayPal's error name); an `id` under `vault`, and a payment token's own
 * id and links, are the saved method itself.
 */
function blank(value: unknown, parent = "", top = true, token = false): unknown {
  if (Array.isArray(value)) return value.map((entry) => blank(entry, parent, false, token));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => {
    const secret = PRIVATE.has(key) || (key === "name" && !top) || (key === "id" && (parent === "vault" || (token && top))) || (key === "links" && token);
    return [key, secret ? "[private]" : blank(inner, key, false, token)];
  }));
}

/**
 * Sort a failed call the way the old app learned to (setti-app payments/paypal.ts): no answer and never
 * sent → retryable; no answer after sending, 5xx, 408, 409 → unknown; 429 → retryable; other 4xx → rejected.
 */
export function classify(status: number | null, body: Json | null, networkCode?: string): Exclude<Outcome, { kind: "done" }> {
  const details = body?.details as Array<{ issue?: string; description?: string }> | undefined;
  const message = details?.[0]?.description ?? (body?.message as string | undefined) ?? (status ? `PayPal answered ${status}` : "No answer from PayPal");
  if (status === null) return networkCode && NOT_SENT.has(networkCode) ? { kind: "retryable", message } : { kind: "unknown", message };
  if (status >= 200 && status < 300) return { kind: "unknown", message: "PayPal accepted this but its answer couldn't be read." };
  if (status === 429) return { kind: "retryable", message };
  if (status >= 500 || status === 408 || status === 409) return { kind: "unknown", message };
  return { kind: "rejected", code: details?.[0]?.issue ?? (body?.name as string | undefined) ?? `HTTP_${status}`, message };
}

export class PayPalHttp {
  readonly baseUrl: string;
  private token: { value: string; until: number } | null = null;
  private readonly fetch: typeof fetch;

  constructor(private readonly config: PayPalConfig) {
    this.baseUrl = (config.baseUrl ?? SANDBOX).replace(/\/$/, "");
    // Live PayPal is never used yet: anything but the Sandbox host refuses to start.
    if (this.baseUrl !== SANDBOX) throw new Error(`PayPal: only the Sandbox (${SANDBOX}) is allowed, not ${this.baseUrl}.`);
    this.fetch = config.fetch ?? fetch;
  }

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.until) return this.token.value;
    const response = await this.fetch(`${this.baseUrl}/v1/oauth2/token`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(this.config.timeoutMs ?? 15_000),
    });
    const body = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!response.ok || !body.access_token) throw new Error(`PayPal sign-in failed (${response.status}). Check PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET.`);
    this.token = { value: body.access_token, until: Date.now() + ((body.expires_in ?? 300) - 60) * 1000 };
    return body.access_token;
  }

  /** One call. `requestId` makes PayPal answer a repeat with the first result instead of acting twice. */
  async send(call: string, method: "GET" | "POST" | "DELETE", path: string, options: { body?: Json; requestId?: string; operationId?: string } = {}, retried = false): Promise<Answer> {
    const answer = await this.once(call, method, path, options);
    if (answer.ok || answer.status !== 401) return answer;
    this.token = null;
    if (!retried) return this.send(call, method, path, options, true);
    return { ok: false, status: 401, outcome: { kind: "retryable", message: "PayPal didn't accept Setti's sign-in. Check PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET." } };
  }

  private async once(call: string, method: "GET" | "POST" | "DELETE", path: string, options: { body?: Json; requestId?: string; operationId?: string }): Promise<Answer> {
    const started = Date.now();
    let status: number | null = null;
    let body: Json | null = null;
    let debugId: string | null = null;
    let token: string;
    try {
      token = await this.accessToken();
    } catch (error) {
      // Without a token the money call never left: safe to try again later.
      return { ok: false, status: null, outcome: { kind: "retryable", message: error instanceof Error ? error.message : "PayPal sign-in failed" } };
    }
    try {
      const response = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          prefer: "return=representation",
          ...(options.requestId && { "paypal-request-id": options.requestId }),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 15_000),
      });
      status = response.status;
      debugId = response.headers.get("paypal-debug-id");
      const text = await response.text();
      body = text ? (JSON.parse(text) as Json) : {};
      if (response.ok) return { ok: true, status, body };
      return { ok: false, status, outcome: classify(status, body) };
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      return { ok: false, status, outcome: classify(status, body, code) };
    } finally {
      const token = path.startsWith("/v3/vault/payment-tokens");
      await this.config.record?.({
        operationId: options.operationId ?? null, call, httpStatus: status, requestId: options.requestId ?? null, debugId,
        request: options.body ? blank(options.body, "", true, false) : null, response: body ? blank(body, "", true, token) : null, durationMs: Date.now() - started,
      }).catch(() => undefined); // the record is for people; a failed write never changes the money
    }
  }
}

/** Integer cents → PayPal's "123.45". Setti's currencies all have two decimals. */
export const toValue = (cents: number) => `${Math.trunc(cents / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
/** PayPal's "123.45" → integer cents. */
export const fromValue = (value: unknown) => (typeof value === "string" ? Math.round(Number(value) * 100) : undefined);

export const link = (body: Json, rel: string) => (body.links as Array<{ rel: string; href: string }> | undefined)?.find((entry) => entry.rel === rel)?.href;
