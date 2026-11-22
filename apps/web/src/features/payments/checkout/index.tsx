import type { ComponentType } from "react";
import type { CheckoutStart } from "@setti/contracts";
import { RedirectCheckout } from "./redirect/RedirectCheckout";
import { TestCheckout } from "./test/TestCheckout";

/*
 * The one place the web app picks a provider's checkout (DESIGN 6.9, layer 3). The server names the
 * provider and hands over data only that provider's checkout reads; pages never name a provider.
 * A provider that sends the client to its own page (PayPal, and hosted pages like Stripe Checkout,
 * Adyen or Alipay) uses the redirect checkout; a provider with in-page buttons would add its own here.
 */

export interface CheckoutProps {
  start: CheckoutStart;
  /** The provider's public settings (a client id), for checkouts that run in the page. */
  settings: Record<string, string>;
  /** What the client is approving, in their words: "Save a payment method", "Pay $1,234.00". */
  title: string;
  /** Call once the client approved, so the server can finish it. */
  onApproved: () => void;
  onCancel: () => void;
}

const BY_PROVIDER: Record<string, ComponentType<CheckoutProps>> = {
  paypal: RedirectCheckout,
};

export function Checkout(props: CheckoutProps) {
  // The in-memory test provider moves no money; its stand-in approval only exists outside production.
  const Component = props.start.provider.startsWith("fake") && import.meta.env.DEV ? TestCheckout : (BY_PROVIDER[props.start.provider] ?? RedirectCheckout);
  return <Component {...props} />;
}
