/**
 * Public Lemon Squeezy identifiers shared by the landing site and the Netlify
 * functions in `netlify/`. None of these are credentials. Lemon Squeezy scopes
 * products per mode, so each product has a live and a test variant; see
 * dev/active/RELEASE_CHECKLIST.md §5.1 for where the ids come from.
 *
 * Deleted with `ls-webhook` at cutover (see
 * dev/backlog/STRIPE_MANAGED_PAYMENTS_MIGRATION_PLAN.md §7).
 */
export const LS_STORE_URL = "https://ctrlyoke.lemonsqueezy.com";

/** Store-level customer portal: buyers sign in by email link to manage or cancel. */
export const LS_CUSTOMER_PORTAL_URL = `${LS_STORE_URL}/billing`;

export const LS_PRODUCT = {
  PRO: "pro",
  ENTERPRISE: "enterprise",
} as const;
export type LsProduct = (typeof LS_PRODUCT)[keyof typeof LS_PRODUCT];

/** Each product's single ("Default") variant id, which webhooks carry as `variant_id`. */
export const LS_VARIANT_IDS: Readonly<
  Record<"live" | "test", Readonly<Record<LsProduct, number>>>
> = {
  live: { [LS_PRODUCT.PRO]: 2256371, [LS_PRODUCT.ENTERPRISE]: 2256370 },
  test: { [LS_PRODUCT.PRO]: 2059579, [LS_PRODUCT.ENTERPRISE]: 2105478 },
};

/** Hosted checkout links (each product's Share → checkout link). */
export const LS_CHECKOUT_URLS: Readonly<
  Record<"live" | "test", Readonly<Record<LsProduct, string>>>
> = {
  live: {
    [LS_PRODUCT.PRO]: `${LS_STORE_URL}/checkout/buy/5216b82f-8571-4ce4-9e8f-37659c88aea1`,
    [LS_PRODUCT.ENTERPRISE]: `${LS_STORE_URL}/checkout/buy/f8f7299d-2e90-4bcd-9c3c-b9f946f0bb83`,
  },
  test: {
    [LS_PRODUCT.PRO]: `${LS_STORE_URL}/checkout/buy/42b28b35-c63d-4fdd-9a65-e782bb103cde`,
    [LS_PRODUCT.ENTERPRISE]: `${LS_STORE_URL}/checkout/buy/d7ea080b-0432-4b94-b37c-36d0b0475b19`,
  },
};
