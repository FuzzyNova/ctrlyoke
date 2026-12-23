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
 * Each product's single price id. Both sets come from the Lemon Squeezy
 * migration, which copied the products to the sandbox (December 20, 2026) and
 * to live mode (December 22, 2026). Product ids match across the two modes, but
 * price ids don't.
 */
export const STRIPE_PRICE_IDS: Readonly<
  Record<StripeMode, Readonly<Record<StripeProduct, string | null>>>
> = {
  live: {
    [STRIPE_PRODUCT.PRO]: "price_1UpVjgKE6SPSLNPkEEGdNdMt",
    [STRIPE_PRODUCT.ENTERPRISE]: "price_1UpVjfKE6SPSLNPkKh98SWIo",
  },
  sandbox: {
    [STRIPE_PRODUCT.PRO]: "price_1Uor88PIDBLgMDHnk4Bt6GLm",
    [STRIPE_PRODUCT.ENTERPRISE]: "price_1Uor86PIDBLgMDHnzjJEDPHG",
  },
};

/**
 * Publishable keys for Stripe.js, which shows the on-page checkout. Stripe
 * means these to be public; they can't read or change anything in the account.
 */
export const STRIPE_PUBLISHABLE_KEYS: Readonly<Record<StripeMode, string>> = {
  live: "pk_live_51UorBWKE6SPSLNPk9REC7OCMvqKtf284uLdqDbGqnoPNkyEZb35vQmIz2rd1pGEYgP3VQ0UzxnnlssnMxqwuxPkv00FIIMF9Zi",
  sandbox:
    "pk_test_51UoqzWPIDBLgMDHnqsddAvmdvtzKRC7JBtDH4EjwdV5e3UUGLnZw6QUu9m5WcgEh8fEosTLXYJDtfJ8rFA2fjAfq00hib3TgbA",
};

/**
 * Stripe's browser script, on the release that matches STRIPE_API_VERSION.
 * Stripe requires loading it from their domain. Load it only once a buyer
 * continues to payment, so visitors who are just browsing never fetch it.
 */
export const STRIPE_JS_URL = "https://js.stripe.com/basil/stripe.js";

/**
 * Where buyers manage or cancel a subscription, change a payment method, and
 * find receipts. Managed Payments sends this to Link, the merchant of record.
 * Revisit if a Stripe Customer Portal works for Managed Payments (plan §8.3).
 */
export const CUSTOMER_PORTAL_URL = "https://link.com";

/**
 * Countries (ISO 3166-1 alpha-2) where Managed Payments handles sales tax, VAT,
 * and GST, from the cross-border list on Stripe's tax compliance page. A sale
 * anywhere else leaves the tax to Fuzzy Nova, so a Radar rule with this same list
 * blocks it. The weekly `check-tax-countries` function emails billing@ when
 * Stripe's list no longer matches; update the rule and this list together.
 */
export const TAX_COVERED_COUNTRIES: readonly string[] = [
  "AL",
  "AM",
  "AT",
  "AU",
  "AZ",
  "BB",
  "BE",
  "BG",
  "BM",
  "BN",
  "BY",
  "CA",
  "CH",
  "CM",
  "CY",
  "CZ",
  "DE",
  "DK",
  "EE",
  "EG",
  "ES",
  "FI",
  "FR",
  "GB",
  "GE",
  "GH",
  "GI",
  "GR",
  "HK",
  "HR",
  "HU",
  "ID",
  "IE",
  "IL",
  "IN",
  "IS",
  "IT",
  "JP",
  "KE",
  "KG",
  "KR",
  "KW",
  "KY",
  "KZ",
  "LA",
  "LI",
  "LT",
  "LU",
  "LV",
  "MD",
  "MO",
  "MT",
  "MX",
  "MY",
  "NG",
  "NL",
  "NO",
  "NP",
  "NZ",
  "PH",
  "PL",
  "PT",
  "QA",
  "RO",
  "RS",
  "SA",
  "SE",
  "SG",
  "SI",
  "SK",
  "TH",
  "TJ",
  "TR",
  "TW",
  "UA",
  "UG",
  "US",
  "VG",
  "VN",
  "ZA",
  "ZM",
  "ZW",
];
