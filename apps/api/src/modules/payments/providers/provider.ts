/*
 * What Setti asks of any payment provider (DESIGN 6.9). An adapter turns these neutral calls into one
 * provider's API and its answers back into `Outcome`s; it knows nothing about items, versions or rules.
 * Amounts are integer minor units in `currency`; the adapter converts to whatever its provider wants.
 */

export interface Capabilities {
  /** Can money be held and charged later, and for how many days a hold lasts; null: charge at once instead. */
  hold: { days: number } | null;
  /** Can a client save a payment method that the studio then uses without them. */
  savedMethods: boolean;
  currencies: readonly string[];
  /** How long the provider honors a repeated idempotency key; after that a lost call is only looked up, never resent (decision 51). */
  idempotencyHours: number;
  /**
   * Can Setti ask about an object by its id. A provider that only tells through notifications (some
   * asynchronous captures and refunds) says false: its processing operations wait for parseNotification.
   */
  lookups: boolean;
}

/** Every call names who is paid (decision 37: null is the platform's own account for now), its key and its reference. */
export interface CallContext {
  payee: string | null;
  /** The provider's idempotency key for this call: the same key always means the same call. */
  idempotencyKey: string;
  /** Setti's operation id, stored with the provider's object so it can be found again. */
  reference: string;
  currency: string;
}

export interface SavedMethodInfo {
  /** The provider's token for the saved method. */
  token: string;
  kind: "wallet" | "card" | "bank";
  /** For people: "PayPal · e•••@example.com", "Visa •••• 0061". */
  label: string;
}

/** What the provider says about one object (a hold, a payment, a refund, a checkout) it accepted. */
export interface Reported {
  /**
   * - succeeded: done (held, charged, refunded, released, saved).
   * - processing: accepted, money not settled yet (a pending capture or refund).
   * - needs_buyer: waiting for the client to approve with the provider; `buyerData` says how.
   */
  status: "succeeded" | "processing" | "needs_buyer";
  /** The provider's id of the resulting object (the hold, the payment, the refund). */
  ref?: string;
  /** For a checkout or setup: the id of what the client approves. */
  checkoutRef?: string;
  amount?: number;
  /** What the provider keeps and what reaches the studio, when it says; often only later. */
  fee?: number | null;
  net?: number | null;
  /** When a hold lapses. */
  expiresAt?: Date | null;
  buyerData?: Record<string, unknown>;
  /** A payment method saved along the way. */
  method?: SavedMethodInfo;
}

/**
 * The six results of decision 49, as four kinds: `done` carries the three "accepted" states in
 * `reported.status`; `rejected` (the provider said no), `unknown` (sent, answer lost), `retryable`
 * (never reached the provider).
 */
export type Outcome =
  | { kind: "done"; reported: Reported }
  | { kind: "rejected"; code: string; message: string }
  | { kind: "unknown"; message: string }
  | { kind: "retryable"; message: string };

export type Lookup = "hold" | "payment" | "refund" | "checkout" | "setup";

/**
 * Refusal codes every adapter uses for these two facts, whatever its provider calls them; other codes
 * are the provider's own and only shown to people.
 * - NOT_FOUND: the provider has no such object.
 * - ENDED: a hold that no longer holds money (voided, released, cancelled, expired).
 */
export const NOT_FOUND = "NOT_FOUND";
export const ENDED = "ENDED";

/**
 * What a checkout that sends the client to the provider's own page puts in `buyerData`: the page to
 * send them to. Checkouts in the page instead (buttons, card fields) pass whatever their component reads.
 */
export interface RedirectBuyerData {
  approveUrl: string;
}

export interface PaymentProvider {
  readonly name: string;
  readonly capabilities: Capabilities;
  /** Public settings an in-page checkout for this provider needs (a client id, never a secret); handed to its web component. */
  checkoutSettings(): Record<string, string>;

  /** Start saving a payment method; the client approves it with the provider (needs_buyer). No money moves. */
  startSaveMethod(ctx: CallContext, links: ReturnLinks): Promise<Outcome>;
  /** After the client approved: the saved method (succeeded), or still waiting (needs_buyer). */
  finishSaveMethod(ctx: CallContext, checkoutRef: string): Promise<Outcome>;
  /** A checkout for one amount the client approves with the provider: a hold or a charge, maybe saving the method too. */
  startCheckout(ctx: CallContext, order: CheckoutOrder, links: ReturnLinks): Promise<Outcome>;
  /** Complete an approved checkout: the hold or the payment it became. */
  finishCheckout(ctx: CallContext, checkoutRef: string, intent: "hold" | "charge"): Promise<Outcome>;

  /**
   * Hold with a saved method, the client not present. The provider may still want the client (3-D
   * Secure, a changed wallet): then it answers needs_buyer, and `links` is where the client comes back to.
   */
  hold(ctx: CallContext, methodToken: string, amount: number, description: string, links: ReturnLinks): Promise<Outcome>;
  /** Charge a saved method, the client not present (needs_buyer as for `hold`). */
  charge(ctx: CallContext, methodToken: string, amount: number, description: string, links: ReturnLinks): Promise<Outcome>;
  /** Charge part or all of a hold; the rest is released (every capture is final, decision 53). */
  capture(ctx: CallContext, holdRef: string, amount: number): Promise<Outcome>;
  release(ctx: CallContext, holdRef: string): Promise<Outcome>;
  refund(ctx: CallContext, paymentRef: string, amount: number): Promise<Outcome>;

  /** Where an object stands now, by the provider's id. */
  lookup(what: Lookup, ref: string): Promise<Outcome>;
  /** Find an object by Setti's reference when its id was never received; null when the provider can't search. */
  findByReference(what: Lookup, reference: string): Promise<Outcome | null>;
  deleteMethod(token: string): Promise<Outcome>;

  /**
   * A notification (webhook) from the provider, checked for authenticity, as results by Setti's reference
   * (the operation id each call carried); null when it isn't genuine. Every result still goes through
   * applyResult. Optional until webhooks are set up (they need a public address, at deployment).
   */
  parseNotification?(headers: Record<string, string>, body: string): Promise<Array<{ reference: string; outcome: Outcome }> | null>;
}

export interface CheckoutOrder {
  intent: "hold" | "charge";
  amount: number;
  description: string;
  saveMethod: boolean;
}

/** Where a redirect-based checkout sends the client back to. */
export interface ReturnLinks {
  returnUrl: string;
  cancelUrl: string;
}
