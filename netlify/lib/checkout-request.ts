// Validation and Stripe session building for `create-checkout`. Pure, so the
// rules that make the order the terms-acceptance record are unit-tested.
import {
  CHECKOUT_METADATA_VALUE_MAX_LENGTH,
  ENTERPRISE_ACCEPTANCE_METHOD,
  ENTERPRISE_CHECKOUT_FIELD,
  ENTERPRISE_CHECKOUT_PATH,
  ENTERPRISE_CHECKOUT_REQUIRED_FIELDS,
  POST_PURCHASE_PATH,
  PRICING_PATH,
  PRO_ACCEPTANCE_METHOD,
  SITE_URL,
} from "../../src/license/CheckoutConstants.ts";
import {
  STRIPE_PRODUCT,
  type StripeProduct,
} from "../../src/license/StripeConstants.ts";
import {
  acceptedVersionsRecord,
  type LegalDocumentId,
  type LegalVersionRegistry,
} from "./legal-versions.ts";
import type { StripeFormValue } from "./stripe-form.ts";

/** The documents each checkout page asks the buyer to accept (and links to). */
const ACCEPTED_DOCUMENTS: Readonly<
  Record<StripeProduct, readonly LegalDocumentId[]>
> = {
  [STRIPE_PRODUCT.PRO]: ["eula", "privacy"],
  [STRIPE_PRODUCT.ENTERPRISE]: ["enterprise-terms", "eula", "privacy", "dpa"],
};

/** Fields the buyer types on the Enterprise page. The server sets the rest. */
const ENTERPRISE_BUYER_FIELDS = [
  ENTERPRISE_CHECKOUT_FIELD.LEGAL_NAME,
  ENTERPRISE_CHECKOUT_FIELD.BUSINESS_ADDRESS,
  ENTERPRISE_CHECKOUT_FIELD.REGISTRATION_NUMBER,
  ENTERPRISE_CHECKOUT_FIELD.SIGNER_NAME,
  ENTERPRISE_CHECKOUT_FIELD.SIGNER_EMAIL,
] as const;

const ENTERPRISE_BUYER_REQUIRED_FIELDS: readonly string[] = [
  ENTERPRISE_CHECKOUT_FIELD.LEGAL_NAME,
  ENTERPRISE_CHECKOUT_FIELD.BUSINESS_ADDRESS,
  ENTERPRISE_CHECKOUT_FIELD.SIGNER_NAME,
  ENTERPRISE_CHECKOUT_FIELD.SIGNER_EMAIL,
];

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface CheckoutRequest {
  product: StripeProduct;
  /** Fields the buyer typed, limited to ENTERPRISE_BUYER_FIELDS. Empty for Pro. */
  buyerFields: Readonly<Record<string, string>>;
}

export type CheckoutRequestResult =
  { ok: true; request: CheckoutRequest } | { ok: false; error: string };

const fail = (error: string): CheckoutRequestResult => ({ ok: false, error });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A checkbox arrives as `true` in JSON and as "on" or "true" in a plain form post. */
function isAccepted(value: unknown): boolean {
  return value === true || value === "true" || value === "on";
}

/**
 * Validates the request body: `{ product, accepted, acceptance? }`. The server
 * never creates a session without the acceptance step, and every buyer-typed
 * value must fit Stripe's metadata limit.
 */
export function parseCheckoutRequest(body: unknown): CheckoutRequestResult {
  if (!isRecord(body)) return fail("Request body must be an object.");
  const product = body.product;
  if (product !== STRIPE_PRODUCT.PRO && product !== STRIPE_PRODUCT.ENTERPRISE) {
    return fail("Unknown product.");
  }
  if (!isAccepted(body.accepted)) {
    return fail("The terms must be accepted before checkout.");
  }
  if (product === STRIPE_PRODUCT.PRO) {
    return { ok: true, request: { product, buyerFields: {} } };
  }

  const acceptance = isRecord(body.acceptance) ? body.acceptance : {};
  const buyerFields: Record<string, string> = {};
  for (const field of ENTERPRISE_BUYER_FIELDS) {
    const raw = acceptance[field];
    const value = typeof raw === "string" ? raw.trim() : "";
    if (value.length > CHECKOUT_METADATA_VALUE_MAX_LENGTH) {
      return fail(
        `${field} must be at most ${CHECKOUT_METADATA_VALUE_MAX_LENGTH} characters.`
      );
    }
    if (value) buyerFields[field] = value;
  }
  const missing = ENTERPRISE_BUYER_REQUIRED_FIELDS.filter(
    (field) => !buyerFields[field]
  );
  if (missing.length > 0) {
    return fail(`Missing required fields: ${missing.join(", ")}.`);
  }
  if (!EMAIL_SHAPE.test(buyerFields[ENTERPRISE_CHECKOUT_FIELD.SIGNER_EMAIL])) {
    return fail("Enter a valid work email.");
  }
  return { ok: true, request: { product, buyerFields } };
}

/**
 * The acceptance record stamped onto the session. The timestamp, versions, and
 * method come from the server clock and the deployed legal registry; the
 * browser's copy of any of them is never read.
 */
export function buildCheckoutMetadata(
  request: CheckoutRequest,
  now: Date,
  registry: LegalVersionRegistry
): Record<string, string> {
  const method =
    request.product === STRIPE_PRODUCT.PRO
      ? PRO_ACCEPTANCE_METHOD
      : ENTERPRISE_ACCEPTANCE_METHOD;
  return {
    product: request.product,
    ...request.buyerFields,
    [ENTERPRISE_CHECKOUT_FIELD.ACCEPTED_AT]: now.toISOString(),
    [ENTERPRISE_CHECKOUT_FIELD.ACCEPTED_VERSIONS]: acceptedVersionsRecord(
      registry,
      ACCEPTED_DOCUMENTS[request.product]
    ),
    [ENTERPRISE_CHECKOUT_FIELD.ACCEPTANCE_METHOD]: method,
  };
}

/** The Enterprise fields the webhook requires but a session's metadata lacks (for tests and alerts). */
export function missingEnterpriseAcceptanceFields(
  metadata: Readonly<Record<string, unknown>> | null | undefined
): string[] {
  return ENTERPRISE_CHECKOUT_REQUIRED_FIELDS.filter((field) => {
    const value = metadata?.[field];
    return typeof value !== "string" || !value.trim();
  });
}

/**
 * Body for `POST /v1/checkout/sessions`. Pro is a one-time payment and
 * Enterprise a subscription, which carries the same record on the
 * subscription so it survives past the session.
 */
export function buildCheckoutSessionParams(
  request: CheckoutRequest,
  metadata: Record<string, string>,
  priceId: string
): { [key: string]: StripeFormValue } {
  const isEnterprise = request.product === STRIPE_PRODUCT.ENTERPRISE;
  const signerEmail =
    request.buyerFields[ENTERPRISE_CHECKOUT_FIELD.SIGNER_EMAIL];
  return {
    mode: isEnterprise ? "subscription" : "payment",
    managed_payments: { enabled: true },
    line_items: [{ price: priceId, quantity: 1 }],
    metadata,
    ...(isEnterprise && { subscription_data: { metadata } }),
    ...(signerEmail && { customer_email: signerEmail }),
    success_url: `${SITE_URL}${POST_PURCHASE_PATH}`,
    cancel_url: `${SITE_URL}${isEnterprise ? ENTERPRISE_CHECKOUT_PATH : PRICING_PATH}`,
  };
}
