// Validation and email text for `request-refund`. Pure, so it is unit-tested.
import {
  STRIPE_PRODUCT,
  type StripeProduct,
} from "../../src/license/StripeConstants.ts";

/** Names of the refund form's fields. */
export const REFUND_FIELD = {
  NAME: "name",
  EMAIL: "email",
  PRODUCT: "product",
  ORDER: "order",
  /** Hidden from people. A bot that fills it is ignored. */
  TRAP: "website",
} as const;

export interface RefundRequest {
  name: string;
  email: string;
  product: StripeProduct;
  /** Receipt or order number. Empty when the buyer didn't give one. */
  order: string;
}

export type RefundRequestResult =
  | { kind: "valid"; request: RefundRequest }
  | { kind: "trapped" }
  | { kind: "invalid"; error: string };

const MAX_LENGTH = 200;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The confirmation goes to whatever address was typed, so nothing that works as
 * a link may be echoed in it. Otherwise the form could send spam for a stranger.
 */
const LINK_SHAPE = /:\/\/|www\./i;

const invalid = (error: string): RefundRequestResult => ({
  kind: "invalid",
  error,
});

export function parseRefundRequest(
  fields: Readonly<Record<string, string>>
): RefundRequestResult {
  if (fields[REFUND_FIELD.TRAP]) return { kind: "trapped" };
  const name = (fields[REFUND_FIELD.NAME] ?? "").trim();
  const email = (fields[REFUND_FIELD.EMAIL] ?? "").trim();
  const order = (fields[REFUND_FIELD.ORDER] ?? "").trim();
  const product = fields[REFUND_FIELD.PRODUCT];
  if (!name) return invalid("Enter your name.");
  if (!EMAIL_SHAPE.test(email)) return invalid("Enter a valid email address.");
  if (product !== STRIPE_PRODUCT.PRO && product !== STRIPE_PRODUCT.ENTERPRISE) {
    return invalid("Choose what you bought.");
  }
  if ([name, email, order].some((value) => value.length > MAX_LENGTH)) {
    return invalid(`Each field can have at most ${MAX_LENGTH} characters.`);
  }
  if (LINK_SHAPE.test(name) || LINK_SHAPE.test(order)) {
    return invalid("Remove any web addresses from the form.");
  }
  return { kind: "valid", request: { name, email, product, order } };
}

/** Days we have to pay a refund (EULA §6(c)). */
const REFUND_PAYMENT_DAYS = 14;

/** `2027-01-04`, the last day to pay a refund requested at `receivedAt`. */
export function refundDueDate(receivedAt: Date): string {
  const due = new Date(receivedAt);
  due.setUTCDate(due.getUTCDate() + REFUND_PAYMENT_DAYS);
  return due.toISOString().slice(0, 10);
}

/** `December 21, 2026 at 3:04 PM UTC` */
export function formatReceivedAt(receivedAt: Date): string {
  const date = receivedAt.toLocaleDateString("en-US", {
    dateStyle: "long",
    timeZone: "UTC",
  });
  const time = receivedAt.toLocaleTimeString("en-US", {
    timeStyle: "short",
    timeZone: "UTC",
  });
  return `${date} at ${time} UTC`;
}
