// Glue between Lemon Squeezy (checkout/MoR) and Keygen (licensing) — see
// dev/implemented/PRO_LICENSE_PLAN.md §1.1-1.2 for the architecture this implements.
//
// order_created -> create a Keygen license (idempotent on the LS order id), email
//                  the key. Routes to the Pro or Enterprise Keygen policy based on
//                  which LS product/variant was purchased (see KEYGEN_POLICY_BY_LS_VARIANT).
//                  An Enterprise order without the terms-acceptance custom data
//                  from ctrlyoke.dev/enterprise/checkout still gets its license
//                  (the buyer has paid), but sales@ is alerted to follow up.
// order_refunded -> on a full refund, suspend the Keygen license issued for that
//                  order and email the buyer a refund confirmation. Partial refunds (goodwill credits, tax-only refunds) are
//                  ignored — the buyer still holds a paid license.
// subscription_created / _updated / _cancelled / _resumed / _expired -> record the
//                  LS subscription id, status, and renewal date on the license
//                  created by order_created, so renewal events can find it and the
//                  enterprise-renewal-reminder function knows which subscriptions
//                  will actually renew. None of them suspend anything: every
//                  subscription policy uses Restrict Access expiration, so the
//                  license already locks itself out at term end.
// subscription_payment_success -> on a "renewal" invoice (not "initial"/"updated"),
//                  extend the license's expiry via Keygen's renew action.
// subscription_payment_refunded -> on a full refund of an "initial" or "renewal"
//                  invoice, suspend the subscription's license and email the
//                  buyer; otherwise a refunded
//                  renewal would leave the license extended for another year.
//
// Required env vars (Netlify site settings, never committed):
//   LEMONSQUEEZY_WEBHOOK_SECRET  - HMAC secret shared by the live and test LS webhooks
//   KEYGEN_ADMIN_TOKEN           - "fuzzynova-admin" Keygen admin token (see RELEASE_CHECKLIST.md 4.2)
//   RESEND_API_KEY               - Resend API key for sending the license-delivery email
import * as crypto from "node:crypto";
import {
  KEYGEN_ENTERPRISE_POLICY_ID,
  KEYGEN_PRO_POLICY_ID,
} from "../../src/license/KeygenConstants";
import {
  LS_PRODUCT,
  LS_VARIANT_IDS,
} from "../../src/license/LemonSqueezyConstants";
import { missingEnterpriseAcceptanceFields } from "../lib/checkout-request";
import {
  createLicense,
  renewLicense,
  revokeRefundedLicense,
  sendLicenseEmail,
  sendMissingAcceptanceAlert,
} from "../lib/license-fulfillment";
import {
  LICENSE_METADATA_KEY,
  findLicenseByMetadata,
  metadataString,
  updateLicenseMetadata,
} from "../lib/keygen";
import { shouldIssueTestModeLicense } from "../lib/test-mode-orders";

const KEYGEN_POLICY_BY_PRODUCT = {
  [LS_PRODUCT.PRO]: KEYGEN_PRO_POLICY_ID,
  [LS_PRODUCT.ENTERPRISE]: KEYGEN_ENTERPRISE_POLICY_ID,
} as const;

// Single source of truth for "which LS purchase issues which Keygen license type".
// Route by variant_id rather than product_id: it's present directly on both the
// Order and Subscription webhook resources, and each product has exactly one
// variant. Test variants stay mapped for preview use, but issuance is skipped
// unless ALLOW_TEST_MODE_ORDERS is explicitly enabled.
// The Enterprise policy's own 1-year duration (Expiration Basis: From Creation)
// is what gives an Enterprise license its 1yr initial expiry — no separate expiry
// needs to be passed at issuance here.
const KEYGEN_POLICY_BY_LS_VARIANT: Record<number, string> = Object.fromEntries(
  Object.values(LS_VARIANT_IDS).flatMap((variants) =>
    Object.entries(variants).map(([product, variantId]) => [
      variantId,
      KEYGEN_POLICY_BY_PRODUCT[
        product as keyof typeof KEYGEN_POLICY_BY_PRODUCT
      ],
    ])
  )
);

const LS_EVENT = {
  ORDER_CREATED: "order_created",
  ORDER_REFUNDED: "order_refunded",
  SUBSCRIPTION_CREATED: "subscription_created",
  SUBSCRIPTION_UPDATED: "subscription_updated",
  SUBSCRIPTION_CANCELLED: "subscription_cancelled",
  SUBSCRIPTION_RESUMED: "subscription_resumed",
  SUBSCRIPTION_EXPIRED: "subscription_expired",
  SUBSCRIPTION_PAYMENT_SUCCESS: "subscription_payment_success",
  SUBSCRIPTION_PAYMENT_REFUNDED: "subscription_payment_refunded",
} as const;

// LS subscription-invoice `billing_reason` values (subscription_payment_success
// fires for all three; only a renewal should extend a license's expiry — the
// initial invoice's license was already just created by order_created, and an
// "updated" invoice is a plan-change proration, not a renewal cycle).
const LS_BILLING_REASON = {
  INITIAL: "initial",
  RENEWAL: "renewal",
  UPDATED: "updated",
} as const;

interface LemonSqueezyMeta {
  event_name: string;
  test_mode?: boolean;
  /** Checkout custom data (`checkout[custom][...]`), echoed on order and subscription events. */
  custom_data?: Record<string, unknown>;
}

interface LemonSqueezyOrderPayload {
  meta: LemonSqueezyMeta;
  data: {
    id: string;
    attributes: {
      user_email: string;
      user_name: string;
      status: string;
      /** True only for a full refund; a partial refund leaves this false. */
      refunded: boolean;
      first_order_item: {
        product_id: number;
        variant_id: number;
      };
    };
  };
}

interface LemonSqueezySubscriptionPayload {
  meta: LemonSqueezyMeta;
  data: {
    id: string;
    attributes: {
      order_id: number;
      product_id: number;
      variant_id: number;
      status: string;
      /** ISO-8601; null once the subscription will not renew. */
      renews_at: string | null;
      updated_at: string;
    };
  };
}

interface LemonSqueezySubscriptionInvoicePayload {
  meta: LemonSqueezyMeta;
  data: {
    id: string;
    attributes: {
      subscription_id: number;
      billing_reason: string;
      status: string;
      /** True only for a full refund; a partial refund leaves this false. */
      refunded: boolean;
    };
  };
}

function verifySignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");
  const expectedBuffer = Buffer.from(expected, "utf8");
  const actualBuffer = Buffer.from(signatureHeader, "utf8");
  return (
    expectedBuffer.length === actualBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, actualBuffer)
  );
}

/**
 * Record a subscription's id, status, and renewal date on its license. LS sends
 * subscription events "alongside" order_created but doesn't guarantee ordering,
 * so if the license isn't there yet this throws and lets LS's webhook retry
 * catch it up — the same self-healing idempotency shape as the rest of this
 * file. Events can also arrive out of order relative to each other, so an event
 * older than the state already recorded is ignored.
 */
async function recordSubscriptionState(
  payload: LemonSqueezySubscriptionPayload
): Promise<void> {
  const subscriptionId = payload.data.id;
  const {
    order_id: orderId,
    status,
    renews_at: renewsAt,
    updated_at: updatedAt,
  } = payload.data.attributes;
  const license =
    (await findLicenseByMetadata(
      LICENSE_METADATA_KEY.LS_SUBSCRIPTION_ID,
      subscriptionId
    )) ??
    (await findLicenseByMetadata(
      LICENSE_METADATA_KEY.LS_ORDER_ID,
      String(orderId)
    ));
  if (!license) {
    throw new Error(
      `No Keygen license found for LS order ${orderId} (subscription ${subscriptionId})`
    );
  }
  const recordedAt = metadataString(
    license,
    LICENSE_METADATA_KEY.LS_SUBSCRIPTION_UPDATED_AT
  );
  if (recordedAt && Date.parse(recordedAt) > Date.parse(updatedAt)) {
    return; // a newer event already recorded this subscription's state
  }
  await updateLicenseMetadata(license, {
    [LICENSE_METADATA_KEY.LS_SUBSCRIPTION_ID]: subscriptionId,
    [LICENSE_METADATA_KEY.LS_SUBSCRIPTION_STATUS]: status,
    [LICENSE_METADATA_KEY.LS_SUBSCRIPTION_RENEWS_AT]: renewsAt ?? "",
    [LICENSE_METADATA_KEY.LS_SUBSCRIPTION_UPDATED_AT]: updatedAt,
  });
}

export default async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const secret = process.env.LEMONSQUEEZY_WEBHOOK_SECRET;
  if (
    !secret ||
    !process.env.KEYGEN_ADMIN_TOKEN ||
    !process.env.RESEND_API_KEY
  ) {
    console.error("ls-webhook: missing required environment variables");
    return new Response("Server misconfigured", { status: 500 });
  }

  // Signature is computed over the raw body — must read text() before any JSON.parse.
  const rawBody = await req.text();
  if (!verifySignature(rawBody, req.headers.get("x-signature"), secret)) {
    return new Response("Invalid signature", { status: 401 });
  }

  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(rawBody);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  const eventName = (rawPayload as { meta?: { event_name?: string } }).meta
    ?.event_name;

  try {
    switch (eventName) {
      case LS_EVENT.ORDER_CREATED: {
        const payload = rawPayload as LemonSqueezyOrderPayload;
        const orderId = payload.data.id;
        const {
          user_email: email,
          user_name: name,
          status,
          first_order_item: { variant_id: variantId },
        } = payload.data.attributes;
        // Defensive: order_created is documented as "successfully placed", but don't
        // mint a license off a payload whose own status disagrees.
        if (status !== "paid") {
          return new Response("Ignored (not paid)", { status: 200 });
        }
        if (
          !shouldIssueTestModeLicense(
            payload.meta.test_mode,
            process.env.ALLOW_TEST_MODE_ORDERS
          )
        ) {
          console.info(
            `ls-webhook: skipped license issuance for test-mode order ${orderId}`
          );
          return new Response("Ignored (test-mode order)", { status: 200 });
        }
        const policyId = KEYGEN_POLICY_BY_LS_VARIANT[variantId];
        if (!policyId) {
          throw new Error(
            `Unrecognized LS variant_id ${variantId} on order ${orderId} — no Keygen policy mapped in KEYGEN_POLICY_BY_LS_VARIANT`
          );
        }
        let license = await findLicenseByMetadata(
          LICENSE_METADATA_KEY.LS_ORDER_ID,
          orderId
        );
        if (!license) {
          if (policyId === KEYGEN_ENTERPRISE_POLICY_ID) {
            const missing = missingEnterpriseAcceptanceFields(
              payload.meta.custom_data
            );
            // Sent before the license exists so a failed send is retried with
            // the whole event; a duplicate alert is harmless, a lost one is not.
            if (missing.length > 0) {
              await sendMissingAcceptanceAlert({
                orderLabel: `Lemon Squeezy order ${orderId}`,
                buyerEmail: email,
                buyerName: name,
                missingFields: missing,
                testMode: payload.meta.test_mode === true,
              });
            }
          }
          license = await createLicense({
            policyId,
            buyerEmail: email,
            buyerName: name,
            providerMetadata: { [LICENSE_METADATA_KEY.LS_ORDER_ID]: orderId },
          });
          await sendLicenseEmail(email, name, license.attributes.key);
        }
        return new Response("OK", { status: 200 });
      }
      case LS_EVENT.ORDER_REFUNDED: {
        // Fires for full *and* partial refunds; only a full refund revokes.
        // Refund handling remains enabled for test-mode events so any license
        // issued before this guard can still be revoked.
        const payload = rawPayload as LemonSqueezyOrderPayload;
        if (!payload.data.attributes.refunded) {
          return new Response("Ignored (partial refund)", { status: 200 });
        }
        await revokeRefundedLicense(
          await findLicenseByMetadata(
            LICENSE_METADATA_KEY.LS_ORDER_ID,
            payload.data.id
          ),
          payload.data.id
        );
        return new Response("OK", { status: 200 });
      }
      case LS_EVENT.SUBSCRIPTION_CREATED:
      case LS_EVENT.SUBSCRIPTION_UPDATED:
      case LS_EVENT.SUBSCRIPTION_CANCELLED:
      case LS_EVENT.SUBSCRIPTION_RESUMED:
      case LS_EVENT.SUBSCRIPTION_EXPIRED: {
        // Records state only. Cancellation and expiry deliberately do not
        // suspend: Restrict Access expiration ends the license at term end —
        // see RELEASE_CHECKLIST.md §4.4 item 3.
        const payload = rawPayload as LemonSqueezySubscriptionPayload;
        if (
          !shouldIssueTestModeLicense(
            payload.meta.test_mode,
            process.env.ALLOW_TEST_MODE_ORDERS
          )
        ) {
          console.info(
            `ls-webhook: skipped subscription state update for test-mode subscription ${payload.data.id}`
          );
          return new Response("Ignored (test-mode subscription)", {
            status: 200,
          });
        }
        await recordSubscriptionState(payload);
        return new Response("OK", { status: 200 });
      }
      case LS_EVENT.SUBSCRIPTION_PAYMENT_SUCCESS: {
        const payload = rawPayload as LemonSqueezySubscriptionInvoicePayload;
        const {
          subscription_id: subscriptionId,
          billing_reason: billingReason,
          status,
        } = payload.data.attributes;
        if (status !== "paid") {
          return new Response("Ignored (not paid)", { status: 200 });
        }
        if (billingReason !== LS_BILLING_REASON.RENEWAL) {
          // "initial" -> order_created already created the license with its
          // policy's own creation-based expiry. "updated" -> a plan-change
          // proration, not a renewal cycle. Neither should extend expiry.
          return new Response("Ignored (not a renewal)", { status: 200 });
        }
        if (
          !shouldIssueTestModeLicense(
            payload.meta.test_mode,
            process.env.ALLOW_TEST_MODE_ORDERS
          )
        ) {
          console.info(
            `ls-webhook: skipped license renewal for test-mode subscription ${subscriptionId}`
          );
          return new Response("Ignored (test-mode renewal)", { status: 200 });
        }
        const license = await findLicenseByMetadata(
          LICENSE_METADATA_KEY.LS_SUBSCRIPTION_ID,
          String(subscriptionId)
        );
        if (!license) {
          throw new Error(
            `No Keygen license found for LS subscription ${subscriptionId} (invoice ${payload.data.id})`
          );
        }
        await renewLicense(license, payload.data.id);
        return new Response("OK", { status: 200 });
      }
      case LS_EVENT.SUBSCRIPTION_PAYMENT_REFUNDED: {
        const payload = rawPayload as LemonSqueezySubscriptionInvoicePayload;
        const {
          subscription_id: subscriptionId,
          billing_reason: billingReason,
          refunded,
        } = payload.data.attributes;
        if (!refunded) {
          return new Response("Ignored (partial refund)", { status: 200 });
        }
        // Refund handling remains enabled for test-mode events to clean up
        // licenses issued before the issuance guard was added.
        if (billingReason === LS_BILLING_REASON.UPDATED) {
          // Refunding a plan-change proration doesn't undo the paid term.
          return new Response("Ignored (proration refund)", { status: 200 });
        }
        // An initial-invoice refund may also arrive as order_refunded; the
        // suspend and email are idempotent, so handling both is harmless.
        await revokeRefundedLicense(
          await findLicenseByMetadata(
            LICENSE_METADATA_KEY.LS_SUBSCRIPTION_ID,
            String(subscriptionId)
          ),
          payload.data.id
        );
        return new Response("OK", { status: 200 });
      }
      default:
        // Unsubscribed/unrecognized event — acknowledge so LS stops retrying.
        return new Response("Ignored", { status: 200 });
    }
  } catch (err) {
    console.error("ls-webhook error:", err);
    return new Response("Internal Error", { status: 500 });
  }
};
