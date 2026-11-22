import { db } from "../../../shared/db/client.js";
import { providerCalls } from "../schema.js";
import { FakeProvider, fakeProviders } from "./fake/index.js";
import { PayPalProvider } from "./paypal/index.js";
import type { PaymentProvider } from "./provider.js";

/*
 * The one door between Setti's payment rules and the providers (decision 54). Rules ask for a provider
 * by the name stored on the row they act on, so money already with one provider stays with it whatever
 * the configuration says later; `PAYMENT_PROVIDER` only picks the provider for new checkouts and methods.
 */

export { ENDED, NOT_FOUND, type CallContext, type Lookup, type Outcome, type PaymentProvider } from "./provider.js";

const providers = new Map<string, PaymentProvider>();
const production = process.env.NODE_ENV === "production";

// The in-memory provider moves no real money, so it never runs in production.
if (!production) for (const fake of fakeProviders()) providers.set(fake.name, fake);

// PayPal, when its credentials are set (Sandbox only for now). Every HTTP call is kept in provider_calls.
if (process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET) {
  providers.set("paypal", new PayPalProvider({
    clientId: process.env.PAYPAL_CLIENT_ID, clientSecret: process.env.PAYPAL_CLIENT_SECRET, baseUrl: process.env.PAYPAL_BASE_URL || undefined,
    record: async (entry) => void (await db.insert(providerCalls).values({ ...entry, provider: "paypal" })),
  }));
}

export function providerNamed(name: string): PaymentProvider {
  const provider = providers.get(name);
  if (!provider) throw new Error(`Payment provider "${name}" isn't configured on this server.`);
  return provider;
}

/** The provider new checkouts and saved methods use. */
export function currentProvider(): PaymentProvider {
  const name = process.env.PAYMENT_PROVIDER ?? (production ? "" : "fake");
  if (production && name.startsWith("fake")) throw new Error("The test payment provider can't run in production.");
  return providerNamed(name);
}

/** Whether the test provider is on (never in production): its approval route exists only then. */
export const testProviderOn = () => !production;

/** The test provider's "buyer approves": for its stand-in approval dialog and tests. False outside development. */
export function approveTestCheckout(ref: string): boolean {
  return [...providers.values()].some((provider) => provider instanceof FakeProvider && provider.approve(ref));
}

/** The in-memory provider by name, for tests that script its answers. */
export function fakeProvider(name = "fake"): FakeProvider {
  const provider = providers.get(name);
  if (!(provider instanceof FakeProvider)) throw new Error(`No fake provider "${name}".`);
  return provider;
}
