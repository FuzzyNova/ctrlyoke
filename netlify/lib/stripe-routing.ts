// Maps a Stripe price id to the Keygen policy it issues. Routing by price id
// (rather than session metadata) also covers purchases a Dashboard Payment
// Link or the migration tooling creates, which carry no metadata of ours.
import {
  KEYGEN_ENTERPRISE_POLICY_ID,
  KEYGEN_PRO_POLICY_ID,
} from "../../src/license/KeygenConstants.ts";
import {
  STRIPE_PRICE_IDS,
  STRIPE_PRODUCT,
  type StripeProduct,
} from "../../src/license/StripeConstants.ts";

export const KEYGEN_POLICY_BY_PRODUCT: Readonly<Record<StripeProduct, string>> =
  {
    [STRIPE_PRODUCT.PRO]: KEYGEN_PRO_POLICY_ID,
    [STRIPE_PRODUCT.ENTERPRISE]: KEYGEN_ENTERPRISE_POLICY_ID,
  };

/** The Keygen policy for the first recognized price in `priceIds`, or null when none is ours. */
export function keygenPolicyForPrices(
  priceIds: readonly string[],
  priceTable: typeof STRIPE_PRICE_IDS = STRIPE_PRICE_IDS
): string | null {
  for (const priceId of priceIds) {
    for (const prices of Object.values(priceTable)) {
      for (const [product, id] of Object.entries(prices)) {
        if (id !== null && id === priceId) {
          return KEYGEN_POLICY_BY_PRODUCT[product as StripeProduct];
        }
      }
    }
  }
  return null;
}

/** `invoice.billing_reason` of a subscription's first invoice and of its yearly renewals. */
export const BILLING_REASON = {
  FIRST: "subscription_create",
  RENEWAL: "subscription_cycle",
} as const;

export interface TermInvoice {
  id: string;
  billing_reason: string;
  /** Unix seconds. */
  created: number;
}

/** How a refunded subscription invoice relates to the term the license is in now. */
export const REFUNDED_TERM = {
  /** It paid for the current term, so the license ends. */
  CURRENT: "current",
  /** It paid for something else (usually an earlier term), so the license stays. */
  NOT_CURRENT: "not-current",
  /** It is a renewal we have not applied yet. Retry once `invoice.paid` has. */
  NOT_APPLIED_YET: "not-applied-yet",
} as const;
export type RefundedTerm = (typeof REFUNDED_TERM)[keyof typeof REFUNDED_TERM];

/**
 * A full refund ends only the term it paid for (EULA §6(e)). `lastRenewal` is
 * the invoice of the last renewal applied to the license, or null while the
 * license is still in its first term.
 */
export function classifyRefundedInvoice(
  refunded: TermInvoice,
  lastRenewal: Pick<TermInvoice, "id" | "created"> | null
): RefundedTerm {
  if (refunded.id === lastRenewal?.id) return REFUNDED_TERM.CURRENT;
  if (refunded.billing_reason === BILLING_REASON.RENEWAL) {
    return !lastRenewal || refunded.created > lastRenewal.created
      ? REFUNDED_TERM.NOT_APPLIED_YET
      : REFUNDED_TERM.NOT_CURRENT;
  }
  return refunded.billing_reason === BILLING_REASON.FIRST && !lastRenewal
    ? REFUNDED_TERM.CURRENT
    : REFUNDED_TERM.NOT_CURRENT;
}

/** True only when the charge is refunded in full; a partial refund leaves `refunded` false. */
export function isFullyRefunded(charge: { refunded?: boolean }): boolean {
  return charge.refunded === true;
}
