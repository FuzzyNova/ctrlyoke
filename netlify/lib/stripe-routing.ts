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

/** True only when the charge is refunded in full; a partial refund leaves `refunded` false. */
export function isFullyRefunded(charge: { refunded?: boolean }): boolean {
  return charge.refunded === true;
}
