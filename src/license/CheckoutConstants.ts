/**
 * Provider-neutral checkout constants shared by the landing site and the
 * Netlify functions in `netlify/`. None of these are credentials.
 */

/** Public origin of the ctrlyoke site. */
export const SITE_URL = "https://ctrlyoke.dev";

/**
 * Where a buyer lands after a successful checkout: the activation steps.
 * @public Imported by `landing/src/config.ts` and `netlify/functions/create-checkout.ts`.
 */
export const POST_PURCHASE_PATH = "/docs/pro/#activate-online";

/** ctrlyoke.dev page that collects Pro terms acceptance before checkout. */
export const PRICING_PATH = "/pricing/";

/** ctrlyoke.dev page that collects Enterprise terms acceptance before checkout. */
export const ENTERPRISE_CHECKOUT_PATH = "/enterprise/checkout/";

/**
 * Keys of the terms-acceptance record the Enterprise checkout page on
 * ctrlyoke.dev sends to `create-checkout`. The function stamps them onto the
 * Stripe Checkout Session metadata, which makes the order the Enterprise
 * terms-acceptance record (PRIVACY.md §3.3 and ENTERPRISE_TERMS.md §2). The
 * Lemon Squeezy checkout stored the same keys as `checkout[custom][<key>]`.
 */
export const ENTERPRISE_CHECKOUT_FIELD = {
  LEGAL_NAME: "customer_legal_name",
  BUSINESS_ADDRESS: "customer_business_address",
  REGISTRATION_NUMBER: "customer_registration_number",
  SIGNER_NAME: "accepted_by_name",
  SIGNER_EMAIL: "accepted_by_email",
  ACCEPTED_AT: "terms_accepted_at",
  ACCEPTED_VERSIONS: "terms_versions",
  ACCEPTANCE_METHOD: "terms_acceptance_method",
} as const;

/**
 * The terms-acceptance subset of the checkout record, which the Pro checkout
 * on ctrlyoke.dev/pricing records too, so a Pro order also shows which EULA
 * and Privacy Policy versions the buyer accepted.
 */
export const CHECKOUT_TERMS_FIELD = {
  ACCEPTED_AT: ENTERPRISE_CHECKOUT_FIELD.ACCEPTED_AT,
  ACCEPTED_VERSIONS: ENTERPRISE_CHECKOUT_FIELD.ACCEPTED_VERSIONS,
  ACCEPTANCE_METHOD: ENTERPRISE_CHECKOUT_FIELD.ACCEPTANCE_METHOD,
} as const;

/** Fields the webhook requires before it treats an Enterprise order as having a complete acceptance record. */
export const ENTERPRISE_CHECKOUT_REQUIRED_FIELDS = [
  ENTERPRISE_CHECKOUT_FIELD.LEGAL_NAME,
  ENTERPRISE_CHECKOUT_FIELD.BUSINESS_ADDRESS,
  ENTERPRISE_CHECKOUT_FIELD.SIGNER_NAME,
  ENTERPRISE_CHECKOUT_FIELD.SIGNER_EMAIL,
  ENTERPRISE_CHECKOUT_FIELD.ACCEPTED_AT,
  ENTERPRISE_CHECKOUT_FIELD.ACCEPTED_VERSIONS,
  ENTERPRISE_CHECKOUT_FIELD.ACCEPTANCE_METHOD,
] as const;

export const ENTERPRISE_ACCEPTANCE_METHOD =
  "checkbox+checkout:ctrlyoke.dev/enterprise/checkout";

export const PRO_ACCEPTANCE_METHOD = "checkbox+checkout:ctrlyoke.dev/pricing";

/** Days of advance notice ENTERPRISE_TERMS.md §4(b) promises before each annual renewal. */
export const ENTERPRISE_RENEWAL_NOTICE_DAYS = 30;

/** Longest value Stripe accepts in one metadata entry. */
export const CHECKOUT_METADATA_VALUE_MAX_LENGTH = 500;

/** Path of the Netlify function that creates a checkout session. */
export const CREATE_CHECKOUT_FUNCTION_PATH =
  "/.netlify/functions/create-checkout";

/** Content type of the no-JavaScript form post to `create-checkout`. */
export const CHECKOUT_FORM_CONTENT_TYPE = "application/x-www-form-urlencoded";
