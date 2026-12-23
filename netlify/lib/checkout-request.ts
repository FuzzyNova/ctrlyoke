// Validation and Stripe session building for `create-checkout`. Pure, so the
// rules behind the terms-acceptance record are unit-tested.
import {
  CHECKOUT_FIELD_MAX_LENGTH,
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
import type { AcceptanceRecord } from "./acceptance-records.ts";
import {
  agreementTexts,
  agreementVersions,
  requiredStatementIds,
  shownAgreement,
} from "./checkout-agreement.ts";
import { nextAnnualCharge } from "./dates.ts";
import type { LegalVersionRegistry } from "./legal-versions.ts";
import type { StripeFormValue } from "./stripe-form.ts";

/** Fields the buyer types on the Enterprise page. The server sets the rest. */
const ENTERPRISE_BUYER_FIELDS = [
  ENTERPRISE_CHECKOUT_FIELD.LEGAL_NAME,
  ENTERPRISE_CHECKOUT_FIELD.BUSINESS_ADDRESS,
  ENTERPRISE_CHECKOUT_FIELD.REGISTRATION_NUMBER,
  ENTERPRISE_CHECKOUT_FIELD.SIGNER_NAME,
  ENTERPRISE_CHECKOUT_FIELD.SIGNER_EMAIL,
  ENTERPRISE_CHECKOUT_FIELD.RENEWAL_SIGNER_NAME,
] as const;

const ENTERPRISE_BUYER_REQUIRED_FIELDS = [
  ENTERPRISE_CHECKOUT_FIELD.LEGAL_NAME,
  ENTERPRISE_CHECKOUT_FIELD.BUSINESS_ADDRESS,
  ENTERPRISE_CHECKOUT_FIELD.SIGNER_NAME,
  ENTERPRISE_CHECKOUT_FIELD.SIGNER_EMAIL,
  ENTERPRISE_CHECKOUT_FIELD.RENEWAL_SIGNER_NAME,
] as const;

/** Makes the on-page payment form match CheckoutDialog.astro (`bg-brand-900`, `bg-sky-400`). */
const EMBEDDED_BRANDING = {
  background_color: "#07222e",
  button_color: "#00bcff",
  border_style: "rounded",
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface CheckoutRequest {
  product: StripeProduct;
  /** Fields the buyer typed, limited to ENTERPRISE_BUYER_FIELDS. Empty for Pro. */
  buyerFields: AcceptanceRecord["buyer"];
  /** The next charge date the Enterprise page showed, `YYYY-MM-DD`. */
  renewalDate?: string;
}

export type CheckoutRequestResult =
  | { ok: true; request: CheckoutRequest }
  | { ok: false; error: string; status: number };

const fail = (error: string, status = 400): CheckoutRequestResult => ({
  ok: false,
  error,
  status,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The ticked statement ids: an array in JSON, one string per box in a form post. */
function acceptedIds(value: unknown): ReadonlySet<unknown> {
  return new Set(Array.isArray(value) ? value : [value]);
}

const reloadError = (reason: string): CheckoutRequestResult =>
  fail(`${reason} Reload the page to review the current version.`, 409);

/** Buying today, give or take a day for a page left open or a wrong clock. */
function isCurrentRenewalDate(value: unknown, now: Date): value is string {
  return [-1, 0, 1].some(
    (days) =>
      value === nextAnnualCharge(new Date(now.getTime() + days * DAY_MS))
  );
}

/**
 * Validates the request body: `{ product, accepted, shown, renewalDate?, acceptance? }`.
 * `accepted` lists the ticked statement ids, `shown` is the agreement the page
 * displayed, and `renewalDate` the next charge date it filled in (Enterprise). The server never creates a session unless every statement is
 * ticked and the page showed the current wording and versions.
 */
export function parseCheckoutRequest(
  body: unknown,
  registry: LegalVersionRegistry,
  now: Date
): CheckoutRequestResult {
  if (!isRecord(body)) return fail("Request body must be an object.");
  const product = body.product;
  if (product !== STRIPE_PRODUCT.PRO && product !== STRIPE_PRODUCT.ENTERPRISE) {
    return fail("Unknown product.");
  }
  // First, because an older page can also have different boxes.
  if (body.shown !== shownAgreement(registry, product)) {
    return reloadError("Our terms changed after you opened this page.");
  }
  const accepted = acceptedIds(body.accepted);
  if (!requiredStatementIds(product).every((id) => accepted.has(id))) {
    return fail("The terms must be accepted before checkout.");
  }
  if (product === STRIPE_PRODUCT.PRO) {
    return { ok: true, request: { product, buyerFields: {} } };
  }

  const { renewalDate } = body;
  if (!isCurrentRenewalDate(renewalDate, now)) {
    return reloadError("The renewal date on this page is out of date.");
  }
  const acceptance = isRecord(body.acceptance) ? body.acceptance : {};
  const buyerFields: AcceptanceRecord["buyer"] = {};
  for (const field of ENTERPRISE_BUYER_FIELDS) {
    const raw = acceptance[field];
    const value = typeof raw === "string" ? raw.trim() : "";
    if (value.length > CHECKOUT_FIELD_MAX_LENGTH) {
      return fail(
        `${field} must be at most ${CHECKOUT_FIELD_MAX_LENGTH} characters.`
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
  if (
    !EMAIL_SHAPE.test(buyerFields[ENTERPRISE_CHECKOUT_FIELD.SIGNER_EMAIL] ?? "")
  ) {
    return fail("Enter a valid work email.");
  }
  return { ok: true, request: { product, buyerFields, renewalDate } };
}

/**
 * The acceptance record saved before the buyer goes to Stripe. The time,
 * versions, wording, and method come from the server; the browser's copy of any
 * of them is never stored.
 */
export function buildAcceptanceRecord(
  request: CheckoutRequest,
  now: Date,
  registry: LegalVersionRegistry
): AcceptanceRecord {
  return {
    schemaVersion: 1,
    product: request.product,
    acceptedAt: now.toISOString(),
    versions: agreementVersions(registry, request.product),
    method:
      request.product === STRIPE_PRODUCT.PRO
        ? PRO_ACCEPTANCE_METHOD
        : ENTERPRISE_ACCEPTANCE_METHOD,
    agreement: agreementTexts(registry, request.product, request.renewalDate),
    buyer: request.buyerFields,
  };
}

/** The Enterprise fields a Lemon Squeezy order's custom data lacks. Deleted with `ls-webhook`. */
export function missingEnterpriseAcceptanceFields(
  metadata: Readonly<Record<string, unknown>> | null | undefined
): string[] {
  return ENTERPRISE_CHECKOUT_REQUIRED_FIELDS.filter((field) => {
    const value = metadata?.[field];
    return typeof value !== "string" || !value.trim();
  });
}

/** Whether the page asked to show the payment form itself instead of redirecting to Stripe. */
export function wantsEmbeddedCheckout(body: unknown): boolean {
  return isRecord(body) && body.embedded === true;
}

/**
 * Body for `POST /v1/checkout/sessions`: a one-time payment for Pro and a
 * subscription for Enterprise. An embedded session is shown in a Stripe iframe
 * on our page; otherwise the buyer is redirected to Stripe's page. It must never carry buyer data or the acceptance
 * record. DPA.md §2(b) and PRIVACY.md §3.3 say we send Stripe neither; the buyer
 * types what Stripe needs into Stripe's own form.
 */
export function buildCheckoutSessionParams(
  product: StripeProduct,
  priceId: string,
  embedded = false
): { [key: string]: StripeFormValue } {
  const isEnterprise = product === STRIPE_PRODUCT.ENTERPRISE;
  const paidUrl = `${SITE_URL}${POST_PURCHASE_PATH}`;
  return {
    mode: isEnterprise ? "subscription" : "payment",
    managed_payments: { enabled: true },
    line_items: [{ price: priceId, quantity: 1 }],
    ...(embedded
      ? {
          ui_mode: "embedded",
          return_url: paidUrl,
          branding_settings: EMBEDDED_BRANDING,
        }
      : {
          success_url: paidUrl,
          cancel_url: `${SITE_URL}${isEnterprise ? ENTERPRISE_CHECKOUT_PATH : PRICING_PATH}`,
        }),
  };
}
