import { randomUUID } from "node:crypto";
import { ENDED, type CallContext, type Capabilities, type CheckoutOrder, type Lookup, type Outcome, type PaymentProvider, type Reported, type SavedMethodInfo } from "../provider.js";

/*
 * A provider that lives in memory, for tests and for trying the app without a provider account.
 * It behaves like a careful real one: idempotency keys repeat results, holds expire, captures and
 * refunds can't exceed what's there. Tests script the next result of any call (decision 49's six),
 * optionally after really doing it, which is how a lost answer looks from Setti's side.
 */

type Call = "startSaveMethod" | "finishSaveMethod" | "startCheckout" | "finishCheckout" | "hold" | "charge" | "capture" | "release" | "refund";

interface FakeObject {
  id: string;
  type: Lookup;
  reference: string;
  amount: number;
  status: "open" | "approved" | "held" | "captured" | "released" | "expired" | "paid" | "refunded";
  /** A processing result settles the next time it's looked up. */
  settling: boolean;
  expiresAt: Date | null;
  refunded: number;
  intent?: "hold" | "charge";
  saveMethod?: boolean;
  method?: SavedMethodInfo;
}

interface Scripted {
  call: Call;
  outcome: Outcome;
  /** Do the call for real first, then answer with `outcome` (a lost answer, a payment still processing). */
  performed: boolean;
}

const FEE = (amount: number) => Math.round(amount * 0.03) + 30;

export class FakeProvider implements PaymentProvider {
  private objects = new Map<string, FakeObject>();
  private answered = new Map<string, Outcome>();
  private scripts: Scripted[] = [];
  /** Every call made, in order, for tests to count. */
  readonly calls: Array<{ call: Call; key: string }> = [];

  constructor(readonly name: string, readonly capabilities: Capabilities) {}

  checkoutSettings() {
    return { mode: "test" };
  }

  /** The next `call` answers `outcome`; with `performed`, it really happens first. */
  script(call: Call, outcome: Outcome, performed = false) {
    this.scripts.push({ call, outcome, performed });
  }

  /** Make a hold lapse now, as if its days ran out. */
  expire(ref: string) {
    const hold = this.objects.get(ref);
    if (hold) Object.assign(hold, { status: "expired", expiresAt: new Date(Date.now() - 1000) });
  }

  find(ref: string) {
    return this.objects.get(ref);
  }

  /** What a buyer does on a provider's page: approve this checkout or setup. False if there's none. */
  approve(ref: string) {
    const object = this.objects.get(ref);
    if (!object || (object.type !== "checkout" && object.type !== "setup")) return false;
    if (object.status === "open") object.status = "approved";
    return true;
  }

  private async run(call: Call, ctx: CallContext | null, act: () => Outcome): Promise<Outcome> {
    this.calls.push({ call, key: ctx?.idempotencyKey ?? "" });
    const index = this.scripts.findIndex((entry) => entry.call === call);
    const scripted = index >= 0 ? this.scripts.splice(index, 1)[0] : undefined;
    if (scripted && !scripted.performed) return scripted.outcome;
    // The same key always gets the same answer, as a real provider's idempotency does.
    const earlier = ctx && this.answered.get(ctx.idempotencyKey);
    const real = earlier ?? act();
    if (ctx && !earlier && real.kind === "done") this.answered.set(ctx.idempotencyKey, real);
    if (scripted?.outcome.kind === "done" && scripted.outcome.reported.status === "processing" && real.kind === "done" && real.reported.ref) {
      this.objects.get(real.reported.ref)!.settling = true;
      return { kind: "done", reported: { ...real.reported, status: "processing", fee: null, net: null } };
    }
    return scripted ? scripted.outcome : real;
  }

  private add(type: Lookup, reference: string, amount: number, status: FakeObject["status"], extra: Partial<FakeObject> = {}) {
    const object: FakeObject = { id: `${type}-${randomUUID()}`, type, reference, amount, status, settling: false, expiresAt: null, refunded: 0, ...extra };
    this.objects.set(object.id, object);
    return object;
  }

  private newMethod(): SavedMethodInfo {
    return { token: `token-${randomUUID()}`, kind: "card", label: "Test card •••• 4242" };
  }

  private heldUntil() {
    return new Date(Date.now() + (this.capabilities.hold?.days ?? 0) * 86_400_000);
  }

  private report(object: FakeObject): Reported {
    const paid = object.type === "payment";
    // A checkout or setup is only done once it's completed; approved and not finished, no money has moved.
    const waiting = (object.type === "checkout" || object.type === "setup") ? object.status !== "paid" : object.status === "open";
    return {
      status: waiting ? "needs_buyer" : object.settling ? "processing" : "succeeded",
      ref: object.id,
      amount: object.amount,
      fee: paid && !object.settling ? FEE(object.amount) : null,
      net: paid && !object.settling ? object.amount - FEE(object.amount) : null,
      expiresAt: object.expiresAt,
      method: object.method,
    };
  }

  private rejected(code: string, message: string): Outcome {
    return { kind: "rejected", code, message };
  }

  startSaveMethod(ctx: CallContext) {
    return this.run("startSaveMethod", ctx, () => {
      if (!this.capabilities.savedMethods) return this.rejected("NOT_SUPPORTED", "Saving payment methods isn't supported.");
      const setup = this.add("setup", ctx.reference, 0, "open");
      return { kind: "done", reported: { status: "needs_buyer", checkoutRef: setup.id, buyerData: { approve: setup.id } } };
    });
  }

  finishSaveMethod(ctx: CallContext, checkoutRef: string) {
    return this.run("finishSaveMethod", ctx, () => {
      const setup = this.objects.get(checkoutRef);
      if (!setup) return this.rejected("NOT_FOUND", "No such setup.");
      if (setup.status === "open") return { kind: "done", reported: { status: "needs_buyer", checkoutRef, buyerData: { approve: checkoutRef } } };
      setup.method ??= this.newMethod();
      setup.status = "paid";
      return { kind: "done", reported: { status: "succeeded", ref: setup.id, method: setup.method } };
    });
  }

  startCheckout(ctx: CallContext, order: CheckoutOrder) {
    return this.run("startCheckout", ctx, () => {
      if (order.intent === "hold" && !this.capabilities.hold) return this.rejected("NOT_SUPPORTED", "Holds aren't supported.");
      const checkout = this.add("checkout", ctx.reference, order.amount, "open", { intent: order.intent, saveMethod: order.saveMethod && this.capabilities.savedMethods });
      return { kind: "done", reported: { status: "needs_buyer", checkoutRef: checkout.id, buyerData: { approve: checkout.id } } };
    });
  }

  finishCheckout(ctx: CallContext, checkoutRef: string) {
    return this.run("finishCheckout", ctx, () => {
      const checkout = this.objects.get(checkoutRef);
      if (!checkout) return this.rejected("NOT_FOUND", "No such checkout.");
      if (checkout.status === "open") return { kind: "done", reported: { status: "needs_buyer", checkoutRef, buyerData: { approve: checkoutRef } } };
      const method = checkout.saveMethod ? this.newMethod() : undefined;
      checkout.status = "paid";
      const result = checkout.intent === "hold"
        ? this.add("hold", checkout.reference, checkout.amount, "held", { expiresAt: this.heldUntil() })
        : this.add("payment", checkout.reference, checkout.amount, "paid");
      return { kind: "done", reported: { ...this.report(result), checkoutRef, method } };
    });
  }

  hold(ctx: CallContext, _token: string, amount: number) {
    return this.run("hold", ctx, () => {
      if (!this.capabilities.hold) return this.rejected("NOT_SUPPORTED", "Holds aren't supported.");
      return { kind: "done", reported: this.report(this.add("hold", ctx.reference, amount, "held", { expiresAt: this.heldUntil() })) };
    });
  }

  charge(ctx: CallContext, _token: string, amount: number) {
    return this.run("charge", ctx, () => ({ kind: "done", reported: this.report(this.add("payment", ctx.reference, amount, "paid")) }));
  }

  capture(ctx: CallContext, holdRef: string, amount: number) {
    return this.run("capture", ctx, () => {
      const hold = this.objects.get(holdRef);
      if (!hold || hold.status !== "held") return this.rejected("HOLD_NOT_OPEN", `The hold is ${hold?.status ?? "missing"}.`);
      if (amount > hold.amount) return this.rejected("AMOUNT_TOO_HIGH", "More than the hold.");
      hold.status = "captured";
      return { kind: "done", reported: this.report(this.add("payment", ctx.reference, amount, "paid")) };
    });
  }

  release(ctx: CallContext, holdRef: string) {
    return this.run("release", ctx, () => {
      const hold = this.objects.get(holdRef);
      if (!hold || hold.status !== "held") return this.rejected("HOLD_NOT_OPEN", `The hold is ${hold?.status ?? "missing"}.`);
      hold.status = "released";
      return { kind: "done", reported: { status: "succeeded", ref: hold.id } };
    });
  }

  refund(ctx: CallContext, paymentRef: string, amount: number) {
    return this.run("refund", ctx, () => {
      const payment = this.objects.get(paymentRef);
      if (!payment || payment.type !== "payment") return this.rejected("NOT_FOUND", "No such payment.");
      if (payment.refunded + amount > payment.amount) return this.rejected("AMOUNT_TOO_HIGH", "More than is left to refund.");
      payment.refunded += amount;
      return { kind: "done", reported: this.report(this.add("refund", ctx.reference, amount, "refunded")) };
    });
  }

  async lookup(_what: Lookup, ref: string): Promise<Outcome> {
    const object = this.objects.get(ref);
    if (!object) return this.rejected("NOT_FOUND", "No such object.");
    const reported = this.report(object);
    object.settling = false;
    if (object.status === "released" || object.status === "expired") return { kind: "rejected", code: ENDED, message: `The hold was ${object.status}.` };
    return { kind: "done", reported };
  }

  async findByReference(what: Lookup, reference: string): Promise<Outcome | null> {
    const object = [...this.objects.values()].find((entry) => entry.reference === reference && entry.type === what);
    return object ? { kind: "done", reported: this.report(object) } : { kind: "rejected", code: "NOT_FOUND", message: "Nothing with that reference." };
  }

  async deleteMethod(): Promise<Outcome> {
    return { kind: "done", reported: { status: "succeeded" } };
  }
}

const everything: Capabilities = { hold: { days: 29 }, savedMethods: true, currencies: ["USD", "EUR", "GBP", "CAD", "AUD"], idempotencyHours: 6, lookups: true };

/** Three set-ups the tests run every flow on (decision 54): all features, no holds, no saved methods. */
export const fakeProviders = () => [
  new FakeProvider("fake", everything),
  new FakeProvider("fake-no-hold", { ...everything, hold: null }),
  new FakeProvider("fake-no-saved", { ...everything, savedMethods: false }),
];
