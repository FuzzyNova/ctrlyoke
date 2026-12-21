/**
 * Public Stripe identifiers shared by the landing site and the Netlify
 * functions in `netlify/`. None of these are credentials.
 */

/**
 * API version pinned on every request, so a Dashboard default change cannot
 * alter payloads. Managed Payments needs `2025-03-31.basil` or later, and the
 * Dashboard's webhook endpoint picker offers `2025-08-27.basil` as the oldest
 * basil release. Under
 * `basil`, `current_period_end` lives on the subscription item and an
 * invoice's subscription id is at `parent.subscription_details.subscription`.
 * Webhook payloads use the version of the webhook endpoint, so create each
 * endpoint on this same version.
 */
export const STRIPE_API_VERSION = "2025-08-27.basil";

export const STRIPE_API_BASE_URL = "https://api.stripe.com/v1";

export const STRIPE_PRODUCT = {
  PRO: "pro",
  ENTERPRISE: "enterprise",
} as const;
export type StripeProduct =
  (typeof STRIPE_PRODUCT)[keyof typeof STRIPE_PRODUCT];

export type StripeMode = "live" | "sandbox";

/**
 * Each product's single price id. Sandbox ids come from the Lemon Squeezy
 * migration's product mapping report (December 20, 2026). Live ids are `null`
 * until the Toolkit's one-time Copy products runs at go-live: Lemon Squeezy's
 * guide says imported products keep the same ids in live mode, so they may turn
 * out identical to the sandbox ids. Verify against the live mapping report
 * before filling them in.
 */
export const STRIPE_PRICE_IDS: Readonly<
  Record<StripeMode, Readonly<Record<StripeProduct, string | null>>>
> = {
  live: { [STRIPE_PRODUCT.PRO]: null, [STRIPE_PRODUCT.ENTERPRISE]: null },
  sandbox: {
    [STRIPE_PRODUCT.PRO]: "price_1Uor88PIDBLgMDHnk4Bt6GLm",
    [STRIPE_PRODUCT.ENTERPRISE]: "price_1Uor86PIDBLgMDHnzjJEDPHG",
  },
};

/**
 * Where buyers manage or cancel a subscription, change a payment method, and
 * find receipts. Managed Payments sends this to Link, the merchant of record.
 * Revisit if a Stripe Customer Portal works for Managed Payments (plan §8.3).
 */
export const CUSTOMER_PORTAL_URL = "https://link.com";
