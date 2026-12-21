// Glue between Stripe Managed Payments (checkout/MoR) and Keygen (licensing) — the
// Stripe counterpart of ls-webhook.ts. See
// dev/backlog/STRIPE_MANAGED_PAYMENTS_MIGRATION_PLAN.md §4.3.
//
// checkout.session.completed / checkout.session.async_payment_succeeded
//                -> when paid, create a Keygen license (idempotent on the session id)
//                   and email the key. Routes to the Pro or Enterprise policy by price
//                   id. An Enterprise session without the terms-acceptance metadata
//                   still gets its license (the buyer has paid), but sales@ is alerted.
// customer.subscription.created / .updated / .deleted
//                -> record the subscription's status and renewal date on its license
//                   so the enterprise-renewal-reminder function knows which
//                   subscriptions will renew. Never suspends: every subscription
//                   policy uses Restrict Access expiration, so the license locks
//                   itself out at term end.
// invoice.paid   -> on a renewal invoice (billing_reason "subscription_cycle"),
//                   extend the license's expiry via Keygen's renew action.
// charge.refunded -> on a full refund, suspend the license and email the buyer. Stripe
//                   can refund on its own, so this observes refunds instead of
//                   assuming we started them.
// charge.dispute.created -> alert billing@. Never suspends automatically.
//
// Required env vars (Netlify site settings, never committed):
//   STRIPE_WEBHOOK_SECRET          - signing secret of the live webhook endpoint
//   STRIPE_SANDBOX_WEBHOOK_SECRET  - signing secret of the sandbox endpoint (optional)
//   STRIPE_SECRET_KEY              - restricted key: read Checkout Sessions, Invoices, Invoice
//                                    Payments, and Charges
//   STRIPE_SANDBOX_SECRET_KEY      - the same, for sandbox events (optional)
//   KEYGEN_ADMIN_TOKEN, RESEND_API_KEY - as for ls-webhook
import { KEYGEN_ENTERPRISE_POLICY_ID } from "../../src/license/KeygenConstants";
import { missingEnterpriseAcceptanceFields } from "../lib/checkout-request";
import {
  createLicense,
  renewLicense,
  revokeRefundedLicense,
  sendDisputeAlert,
  sendLicenseEmail,
  sendMissingAcceptanceAlert,
} from "../lib/license-fulfillment";
import {
  LICENSE_METADATA_KEY,
  SUBSCRIPTION_STATE,
  findLicenseByMetadata,
  metadataString,
  updateLicenseMetadata,
  type KeygenLicense,
} from "../lib/keygen";
import { stripeGet } from "../lib/stripe";
import { isFullyRefunded, keygenPolicyForPrices } from "../lib/stripe-routing";
import { verifyStripeSignature } from "../lib/stripe-signature";
import { shouldIssueTestModeLicense } from "../lib/test-mode-orders";
import { ENTERPRISE_CHECKOUT_FIELD } from "../../src/license/CheckoutConstants";

const STRIPE_EVENT = {
  CHECKOUT_COMPLETED: "checkout.session.completed",
  CHECKOUT_ASYNC_PAYMENT_SUCCEEDED: "checkout.session.async_payment_succeeded",
  SUBSCRIPTION_CREATED: "customer.subscription.created",
  SUBSCRIPTION_UPDATED: "customer.subscription.updated",
  SUBSCRIPTION_DELETED: "customer.subscription.deleted",
  INVOICE_PAID: "invoice.paid",
  CHARGE_REFUNDED: "charge.refunded",
  DISPUTE_CREATED: "charge.dispute.created",
} as const;

/** `invoice.billing_reason` of a recurring renewal. The first invoice's license already exists. */
const BILLING_REASON_RENEWAL = "subscription_cycle";

interface StripeEvent {
  id: string;
  type: string;
  /** Unix seconds. */
  created: number;
  livemode: boolean;
  data: { object: unknown };
}

interface StripeCheckoutSession {
  id: string;
  payment_status: string;
  customer: string | null;
  payment_intent: string | null;
  subscription: string | null;
  customer_email: string | null;
  customer_details: { email: string | null; name: string | null } | null;
  metadata: Record<string, string> | null;
}

interface StripeSubscription {
  id: string;
  customer: string;
  status: string;
  cancel_at_period_end: boolean;
  /** Under API `basil` the period end lives on the item, not the subscription. */
  items: { data: { current_period_end?: number }[] };
}

interface StripeInvoice {
  id: string;
  billing_reason: string;
  parent: {
    subscription_details?: { subscription?: string | null } | null;
  } | null;
}

interface StripeCharge {
  id: string;
  refunded: boolean;
  payment_intent: string | null;
}

interface StripeDispute {
  id: string;
  reason: string;
  payment_intent: string | null;
}

const isoFromSeconds = (seconds: number): string =>
  new Date(seconds * 1000).toISOString();

async function lineItemPriceIds(
  sessionId: string,
  livemode: boolean
): Promise<string[]> {
  const items = await stripeGet<{ data: { price: { id: string } | null }[] }>(
    `/checkout/sessions/${encodeURIComponent(sessionId)}/line_items`,
    livemode
  );
  return items.data.flatMap((item) => (item.price ? [item.price.id] : []));
}

/** Issue the license for a paid session, once. */
async function fulfillCheckoutSession(
  session: StripeCheckoutSession,
  event: StripeEvent
): Promise<void> {
  if (
    await findLicenseByMetadata(
      LICENSE_METADATA_KEY.STRIPE_CHECKOUT_SESSION_ID,
      session.id
    )
  ) {
    return; // retried event for a session we already fulfilled
  }
  // checkout.session.completed carries no line items, so fetch them.
  const policyId = keygenPolicyForPrices(
    await lineItemPriceIds(session.id, event.livemode)
  );
  if (!policyId) {
    throw new Error(
      `Session ${session.id} has no price in STRIPE_PRICE_IDS — no Keygen policy mapped`
    );
  }
  const metadata = session.metadata ?? {};
  const email = session.customer_details?.email ?? session.customer_email;
  if (!email) throw new Error(`Session ${session.id} has no buyer email`);
  const name =
    session.customer_details?.name ??
    metadata[ENTERPRISE_CHECKOUT_FIELD.SIGNER_NAME] ??
    "";

  if (policyId === KEYGEN_ENTERPRISE_POLICY_ID) {
    const missing = missingEnterpriseAcceptanceFields(metadata);
    // Sent before the license exists so a failed send is retried with the
    // whole event; a duplicate alert is harmless, a lost one is not.
    if (missing.length > 0) {
      await sendMissingAcceptanceAlert({
        orderLabel: `Stripe Checkout Session ${session.id}`,
        buyerEmail: email,
        buyerName: name,
        missingFields: missing,
        testMode: !event.livemode,
      });
    }
  }

  const license = await createLicense({
    policyId,
    buyerEmail: email,
    buyerName: name,
    providerMetadata: {
      [LICENSE_METADATA_KEY.STRIPE_CHECKOUT_SESSION_ID]: session.id,
      ...(session.customer && {
        [LICENSE_METADATA_KEY.STRIPE_CUSTOMER_ID]: session.customer,
      }),
      ...(session.payment_intent && {
        [LICENSE_METADATA_KEY.STRIPE_PAYMENT_INTENT_ID]: session.payment_intent,
      }),
      ...(session.subscription && {
        [LICENSE_METADATA_KEY.STRIPE_SUBSCRIPTION_ID]: session.subscription,
      }),
    },
  });
  await sendLicenseEmail(email, name, license.attributes.key);
}

/**
 * Record a subscription's status and renewal date on its license. Stripe does
 * not order events, so if the license isn't there yet this throws and lets
 * Stripe's retry catch it up, and an event older than the state already
 * recorded is ignored.
 */
async function recordSubscriptionState(
  subscription: StripeSubscription,
  event: StripeEvent
): Promise<void> {
  const license = await findLicenseByMetadata(
    LICENSE_METADATA_KEY.STRIPE_SUBSCRIPTION_ID,
    subscription.id
  );
  if (!license) {
    throw new Error(
      `No Keygen license found for subscription ${subscription.id}`
    );
  }
  const updatedAt = isoFromSeconds(event.created);
  const recordedAt = metadataString(
    license,
    LICENSE_METADATA_KEY.SUBSCRIPTION_UPDATED_AT
  );
  if (recordedAt && Date.parse(recordedAt) > Date.parse(updatedAt)) {
    return; // a newer event already recorded this subscription's state
  }
  // Stripe keeps `active` until the period ends even after a cancellation.
  const status =
    subscription.status === SUBSCRIPTION_STATE.ACTIVE &&
    subscription.cancel_at_period_end
      ? SUBSCRIPTION_STATE.CANCELING
      : subscription.status;
  const periodEnd = subscription.items.data[0]?.current_period_end;
  await updateLicenseMetadata(license, {
    [LICENSE_METADATA_KEY.SUBSCRIPTION_STATUS]: status,
    [LICENSE_METADATA_KEY.SUBSCRIPTION_RENEWS_AT]: periodEnd
      ? isoFromSeconds(periodEnd)
      : "",
    [LICENSE_METADATA_KEY.SUBSCRIPTION_UPDATED_AT]: updatedAt,
    ...(subscription.customer && {
      [LICENSE_METADATA_KEY.STRIPE_CUSTOMER_ID]: subscription.customer,
    }),
  });
}

/**
 * The license behind a charge. Pro and an Enterprise first payment match on the
 * payment intent. A renewal's payment intent belongs to an invoice, so resolve
 * payment intent -> invoice payment -> invoice -> subscription -> license.
 * TODO(sandbox): confirm the invoice_payments lookup against a real renewal
 * refund (plan §4.3).
 */
async function licenseForPaymentIntent(
  paymentIntentId: string | null,
  livemode: boolean
): Promise<KeygenLicense | null> {
  if (!paymentIntentId) return null;
  const byPaymentIntent = await findLicenseByMetadata(
    LICENSE_METADATA_KEY.STRIPE_PAYMENT_INTENT_ID,
    paymentIntentId
  );
  if (byPaymentIntent) return byPaymentIntent;
  const payments = await stripeGet<{ data: { invoice: string | null }[] }>(
    "/invoice_payments",
    livemode,
    {
      payment: { type: "payment_intent", payment_intent: paymentIntentId },
      limit: 1,
    }
  );
  const invoiceId = payments.data[0]?.invoice;
  if (!invoiceId) return null;
  const invoice = await stripeGet<StripeInvoice>(
    `/invoices/${encodeURIComponent(invoiceId)}`,
    livemode
  );
  const subscriptionId = invoice.parent?.subscription_details?.subscription;
  return subscriptionId
    ? findLicenseByMetadata(
        LICENSE_METADATA_KEY.STRIPE_SUBSCRIPTION_ID,
        subscriptionId
      )
    : null;
}

/** Whether a non-live event may act (sandbox events only with ALLOW_TEST_MODE_ORDERS). */
function mayActOnEvent(event: StripeEvent): boolean {
  return shouldIssueTestModeLicense(
    !event.livemode,
    process.env.ALLOW_TEST_MODE_ORDERS
  );
}

const ok = (body = "OK"): Response => new Response(body, { status: 200 });

export default async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const secrets = [
    process.env.STRIPE_WEBHOOK_SECRET,
    process.env.STRIPE_SANDBOX_WEBHOOK_SECRET,
  ].filter((secret): secret is string => Boolean(secret));
  if (
    secrets.length === 0 ||
    !process.env.KEYGEN_ADMIN_TOKEN ||
    !process.env.RESEND_API_KEY
  ) {
    console.error("stripe-webhook: missing required environment variables");
    return new Response("Server misconfigured", { status: 500 });
  }

  // The signature covers the raw body, so read text() before any JSON.parse.
  const rawBody = await req.text();
  if (
    !verifyStripeSignature(
      rawBody,
      req.headers.get("stripe-signature"),
      secrets
    )
  ) {
    return new Response("Invalid signature", { status: 401 });
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(rawBody) as StripeEvent;
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  try {
    switch (event.type) {
      case STRIPE_EVENT.CHECKOUT_COMPLETED:
      case STRIPE_EVENT.CHECKOUT_ASYNC_PAYMENT_SUCCEEDED: {
        const session = event.data.object as StripeCheckoutSession;
        // A delayed payment method completes unpaid; async_payment_succeeded follows.
        if (session.payment_status !== "paid") return ok("Ignored (not paid)");
        if (!mayActOnEvent(event)) {
          console.info(
            `stripe-webhook: skipped license issuance for sandbox session ${session.id}`
          );
          return ok("Ignored (sandbox session)");
        }
        await fulfillCheckoutSession(session, event);
        return ok();
      }
      case STRIPE_EVENT.SUBSCRIPTION_CREATED:
      case STRIPE_EVENT.SUBSCRIPTION_UPDATED:
      case STRIPE_EVENT.SUBSCRIPTION_DELETED: {
        const subscription = event.data.object as StripeSubscription;
        if (!mayActOnEvent(event)) {
          return ok("Ignored (sandbox subscription)");
        }
        await recordSubscriptionState(subscription, event);
        return ok();
      }
      case STRIPE_EVENT.INVOICE_PAID: {
        const invoice = event.data.object as StripeInvoice;
        if (invoice.billing_reason !== BILLING_REASON_RENEWAL) {
          // The first invoice's license was just created by the session event.
          return ok("Ignored (not a renewal)");
        }
        if (!mayActOnEvent(event)) return ok("Ignored (sandbox renewal)");
        const subscriptionId =
          invoice.parent?.subscription_details?.subscription;
        if (!subscriptionId) {
          throw new Error(`Renewal invoice ${invoice.id} has no subscription`);
        }
        const license = await findLicenseByMetadata(
          LICENSE_METADATA_KEY.STRIPE_SUBSCRIPTION_ID,
          subscriptionId
        );
        if (!license) {
          throw new Error(
            `No Keygen license found for subscription ${subscriptionId} (invoice ${invoice.id})`
          );
        }
        await renewLicense(license, invoice.id);
        return ok();
      }
      case STRIPE_EVENT.CHARGE_REFUNDED: {
        // Refund handling stays enabled for sandbox events so a license issued
        // earlier can still be revoked.
        const charge = event.data.object as StripeCharge;
        if (!isFullyRefunded(charge)) return ok("Ignored (partial refund)");
        await revokeRefundedLicense(
          await licenseForPaymentIntent(charge.payment_intent, event.livemode),
          charge.id
        );
        return ok();
      }
      case STRIPE_EVENT.DISPUTE_CREATED: {
        const dispute = event.data.object as StripeDispute;
        await sendDisputeAlert({
          disputeId: dispute.id,
          reason: dispute.reason,
          license: await licenseForPaymentIntent(
            dispute.payment_intent,
            event.livemode
          ),
          testMode: !event.livemode,
        });
        return ok();
      }
      default:
        // Unsubscribed or unrecognized event: acknowledge so Stripe stops retrying.
        return ok("Ignored");
    }
  } catch (err) {
    console.error(`stripe-webhook error (${event.type} ${event.id}):`, err);
    return new Response("Internal Error", { status: 500 });
  }
};
