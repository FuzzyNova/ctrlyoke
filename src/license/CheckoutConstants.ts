/**
 * Provider-neutral checkout constants shared by the landing site and the
 * Netlify functions in `netlify/`. None of these are credentials.
 */

/** Public origin of the ctrlyoke site. */
export const SITE_URL = "https://ctrlyoke.dev";

/**
 * Where a buyer lands after a successful checkout: the activation steps.
 * @public Imported by `netlify/lib/checkout-request.ts`.
 */
export const POST_PURCHASE_PATH = "/docs/pro/#activate-online";

/** ctrlyoke.dev page that collects Pro terms acceptance before checkout. */
export const PRICING_PATH = "/pricing/";

/** ctrlyoke.dev page that collects Enterprise terms acceptance before checkout. */
export const ENTERPRISE_CHECKOUT_PATH = "/enterprise/checkout/";

/**
 * Keys of the buyer's fields the Enterprise checkout page on ctrlyoke.dev
 * collects. `create-checkout` keeps them in our own acceptance record
 * (`netlify/lib/acceptance-records.ts`) and sends Stripe none of them.
 */
export const ENTERPRISE_CHECKOUT_FIELD = {
  LEGAL_NAME: "customer_legal_name",
  BUSINESS_ADDRESS: "customer_business_address",
  REGISTRATION_NUMBER: "customer_registration_number",
  SIGNER_NAME: "accepted_by_name",
  SIGNER_EMAIL: "accepted_by_email",
  /** The name typed next to the automatic-renewal box. */
  RENEWAL_SIGNER_NAME: "renewal_accepted_by_name",
} as const;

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
 * build until it is set.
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
