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
 * ctrlyoke.dev collects. Under Stripe, `create-checkout` keeps the buyer's
 * fields in our own acceptance record (`netlify/lib/acceptance-records.ts`) and
 * sends Stripe none of them. The Lemon Squeezy checkout stores the same keys as
 * `checkout[custom][<key>]`.
 */
export const ENTERPRISE_CHECKOUT_FIELD = {
  LEGAL_NAME: "customer_legal_name",
  BUSINESS_ADDRESS: "customer_business_address",
  REGISTRATION_NUMBER: "customer_registration_number",
  SIGNER_NAME: "accepted_by_name",
  SIGNER_EMAIL: "accepted_by_email",
  /** The name typed next to the automatic-renewal box. Stripe checkout only. */
  RENEWAL_SIGNER_NAME: "renewal_accepted_by_name",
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

/**
 * ENTERPRISE_TERMS.md §4(b) promises a reminder between 30 and 40 days before
 * each annual renewal. A later one is late and extends the refund period.
 */
export const ENTERPRISE_RENEWAL_NOTICE_DAYS = { LATEST: 30, EARLIEST: 40 };

/** Longest value accepted in one buyer-typed checkout field. */
export const CHECKOUT_FIELD_MAX_LENGTH = 500;

/** Path of the Netlify function that creates a checkout session. */
export const CREATE_CHECKOUT_FUNCTION_PATH =
  "/.netlify/functions/create-checkout";

/** ctrlyoke.dev page with the seller, delivery, and withdrawal details for Pro buyers. */
export const BUYER_INFORMATION_PATH = "/buyer-information/";

/**
 * The seller's phone number on the Buyer Information page. The site refuses to
 * build with Stripe checkout on until it is set.
 */
export const SELLER_PHONE: string | null = "+1 512 588 3129";

/** The merchant of record's terms for a payment. */
export const LINK_TERMS_URL = "https://link.com/terms#sold-through-link-terms";

/** ctrlyoke.dev page with the refund and withdrawal form. */
export const REFUND_PATH = "/refund/";

/** Where the refund form lands after a request is received. */
export const REFUND_RECEIVED_PATH = "/refund/received/";

/** Path of the Netlify function that receives the refund form. */
export const REQUEST_REFUND_FUNCTION_PATH =
  "/.netlify/functions/request-refund";

/** Content type of a no-JavaScript form post to our functions. */
export const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded";
