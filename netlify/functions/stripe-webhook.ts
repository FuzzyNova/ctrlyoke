// Glue between Stripe Managed Payments (checkout/MoR) and Keygen (licensing). See
// dev/implemented/STRIPE_MANAGED_PAYMENTS_MIGRATION_PLAN.md §4.3.
//
// checkout.session.completed / checkout.session.async_payment_succeeded
//                -> when paid, create a Keygen license (idempotent on the session id)
//                   and email the key with the purchase confirmation. Routes to the Pro or Enterprise policy by price
//                   id. The acceptance record that create-checkout stored is emailed to
//                   billing@ and deleted. A session without one still gets its license
//                   (the buyer has paid), but billing@ is alerted. billing@ is also
//                   told to refund an order from a country where Stripe doesn't handle tax.
// customer.subscription.created / .updated / .deleted
//                -> record the subscription's status and renewal date on its license
//                   so the enterprise-renewal-reminder function knows which
//                   subscriptions will renew. Never suspends: every subscription
//                   policy uses Restrict Access expiration, so the license locks
//                   itself out at term end.
// invoice.paid   -> on a renewal invoice (billing_reason "subscription_cycle"),
//                   extend the license's expiry via Keygen's renew action.
// charge.refunded -> on a full refund of the purchase or the current term, suspend the
//                   license and email the buyer. A refund of an earlier term only alerts
//                   billing@. Stripe can refund on its own, so this observes refunds
//                   instead of assuming we started them.
// charge.dispute.created -> alert billing@. Never suspends automatically.
//
// Required env vars (Netlify site settings, never committed):
//   STRIPE_WEBHOOK_SECRET          - signing secret of the live webhook endpoint
//   STRIPE_SANDBOX_WEBHOOK_SECRET  - signing secret of the sandbox endpoint (optional)
//   STRIPE_SECRET_KEY              - restricted key: read Checkout Sessions, Invoices, Invoice
//                                    Payments, and Charges
//   STRIPE_SANDBOX_SECRET_KEY      - the same, for sandbox events (optional)
//   KEYGEN_ADMIN_TOKEN             - "fuzzynova-admin" Keygen admin token (see RELEASE_CHECKLIST.md 4.2)
//   RESEND_API_KEY                 - Resend API key for the buyer emails and internal alerts
import {
  acceptanceStore,
  deleteAcceptanceRecord,
  loadAcceptanceRecord,
} from "../lib/acceptance-records";
import {
  createLicense,
  renewLicense,
  revokeRefundedLicense,
  sendAcceptanceRecordEmail,
  sendDisputeAlert,
  sendLicenseEmail,
  sendNoAcceptanceRecordAlert,
  sendSubscriptionRefundAlert,
} from "../lib/license-fulfillment";
import {
  LICENSE_METADATA_KEY,
  SUBSCRIPTION_STATE,
  findLicenseByMetadata,
  metadataString,
  updateLicenseMetadata,
  type KeygenLicense,
} from "../lib/keygen";
import { BILLING_EMAIL, sendEmail } from "../lib/email";
import { purchaseConfirmation } from "../lib/purchase-confirmation";
import { formatPrice } from "../lib/renewal-reminder";
import { stripeGet } from "../lib/stripe";
import {
  BILLING_REASON,
  REFUNDED_TERM,
  classifyRefundedInvoice,
  isFullyRefunded,
  keygenPolicyForPrices,
  type TermInvoice,
} from "../lib/stripe-routing";
import { verifyStripeSignature } from "../lib/stripe-signature";
import { isTaxCovered, uncoveredOrderEmail } from "../lib/tax-countries";
import { shouldIssueTestModeLicense } from "../lib/test-mode-orders";
import registry from "../../legal/versions.json";
import { ENTERPRISE_CHECKOUT_FIELD } from "../../src/license/CheckoutConstants";
import { KEYGEN_PRO_POLICY_ID } from "../../src/license/KeygenConstants";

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
  /** Unix seconds. */
  created: number;
  payment_status: string;
  customer: string | null;
  payment_intent: string | null;
  subscription: string | null;
  customer_email: string | null;
  customer_details: {
    email: string | null;
    name: string | null;
    address?: { country: string | null } | null;
  } | null;
}

interface StripeSubscription {
  id: string;
  customer: string;
  status: string;
  cancel_at_period_end: boolean;
  /** Under API `basil` the period end lives on the item, not the subscription. */
  items: {
    data: {
      current_period_end?: number;
      price?: { unit_amount: number | null; currency: string };
    }[];
  };
}

interface StripeInvoice extends TermInvoice {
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

/**
 * Issue the license for a paid session, once, and file its acceptance record.
 *
 * The stored record doubles as the "not finished yet" marker: it is deleted
 * last, so a retry after any failed step repeats the emails instead of leaving a
 * paid buyer without a key. (Keygen metadata can't hold that marker, because its
 * writes replace the whole object and would race the subscription events.)
 */
async function fulfillCheckoutSession(
  session: StripeCheckoutSession,
  event: StripeEvent
): Promise<void> {
  const testMode = !event.livemode;
  const store = acceptanceStore(event.livemode ? "live" : "sandbox");
  const record = await loadAcceptanceRecord(store, session);
  const existing = await findLicenseByMetadata(
    LICENSE_METADATA_KEY.STRIPE_CHECKOUT_SESSION_ID,
    session.id
  );
  if (existing && !record) return; // retried event for a finished session

  // checkout.session.completed carries no line items, so fetch them.
  const policyId = keygenPolicyForPrices(
    await lineItemPriceIds(session.id, event.livemode)
  );
  if (!policyId) {
    throw new Error(
      `Session ${session.id} has no price in STRIPE_PRICE_IDS — no Keygen policy mapped`
    );
  }
  const payerEmail = session.customer_details?.email ?? session.customer_email;
  if (!payerEmail) throw new Error(`Session ${session.id} has no buyer email`);
  // Both alerts go out before the license exists so a failed send is retried with
  // the whole event; a duplicate alert is harmless, a lost one is not.
  const country = session.customer_details?.address?.country;
  if (!isTaxCovered(country)) {
    const alert = uncoveredOrderEmail({
      sessionId: session.id,
      paymentIntentId: session.payment_intent,
      subscriptionId: session.subscription,
      payerEmail,
      country,
      testMode,
    });
    await sendEmail(BILLING_EMAIL, alert.subject, alert.html, payerEmail);
  }
  if (!record) {
    await sendNoAcceptanceRecordAlert({
      sessionId: session.id,
      payerEmail,
      testMode,
    });
  }

  // The Enterprise billing contact is the work email from our own form
  // (ENTERPRISE_TERMS.md §1), which can differ from the payer's.
  const buyerEmail =
    record?.buyer[ENTERPRISE_CHECKOUT_FIELD.SIGNER_EMAIL] ?? payerEmail;
  const buyerName =
    record?.buyer[ENTERPRISE_CHECKOUT_FIELD.SIGNER_NAME] ??
    session.customer_details?.name ??
    "";
  const license =
    existing ??
    (await createLicense({
      policyId,
      buyerEmail,
      buyerName,
      providerMetadata: {
        [LICENSE_METADATA_KEY.STRIPE_CHECKOUT_SESSION_ID]: session.id,
        ...(session.customer && {
          [LICENSE_METADATA_KEY.STRIPE_CUSTOMER_ID]: session.customer,
        }),
        ...(session.payment_intent && {
          [LICENSE_METADATA_KEY.STRIPE_PAYMENT_INTENT_ID]:
            session.payment_intent,
        }),
        ...(session.subscription && {
          [LICENSE_METADATA_KEY.STRIPE_SUBSCRIPTION_ID]: session.subscription,
        }),
      },
    }));
  await sendLicenseEmail(
    buyerEmail,
    buyerName,
    license.attributes.key,
    await purchaseConfirmation(
      policyId === KEYGEN_PRO_POLICY_ID,
      record,
      registry.documents
    )
  );
  if (record) {
    await sendAcceptanceRecordEmail({
      record,
      sessionId: session.id,
      licenseId: license.id,
      payerEmail,
      testMode,
    });
    await deleteAcceptanceRecord(store, session);
  }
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
  const item = subscription.items.data[0];
  const periodEnd = item?.current_period_end;
  await updateLicenseMetadata(license, {
    [LICENSE_METADATA_KEY.SUBSCRIPTION_STATUS]: status,
    [LICENSE_METADATA_KEY.SUBSCRIPTION_RENEWS_AT]: periodEnd
      ? isoFromSeconds(periodEnd)
      : "",
    [LICENSE_METADATA_KEY.SUBSCRIPTION_UPDATED_AT]: updatedAt,
    ...(item?.price?.unit_amount && {
      [LICENSE_METADATA_KEY.SUBSCRIPTION_PRICE]: formatPrice(
        item.price.unit_amount,
        item.price.currency
      ),
    }),
    ...(subscription.customer && {
      [LICENSE_METADATA_KEY.STRIPE_CUSTOMER_ID]: subscription.customer,
    }),
  });
}

interface PaidLicense {
  license: KeygenLicense;
  /** The subscription invoice the charge paid. Absent for a one-time purchase. */
  invoice?: StripeInvoice;
}

const getInvoice = (id: string, livemode: boolean): Promise<StripeInvoice> =>
  stripeGet<StripeInvoice>(`/invoices/${encodeURIComponent(id)}`, livemode);

/**
 * The license behind a charge. Pro matches on the payment intent. A
 * subscription charge (the first one too) belongs to an invoice, so resolve
 * payment intent -> invoice payment -> invoice -> subscription -> license.
 */
async function findPaidLicense(
  paymentIntentId: string | null,
  livemode: boolean
): Promise<PaidLicense | null> {
  if (!paymentIntentId) return null;
  const byPaymentIntent = await findLicenseByMetadata(
    LICENSE_METADATA_KEY.STRIPE_PAYMENT_INTENT_ID,
    paymentIntentId
  );
  if (byPaymentIntent) return { license: byPaymentIntent };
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
  const invoice = await getInvoice(invoiceId, livemode);
  const subscriptionId = invoice.parent?.subscription_details?.subscription;
  if (!subscriptionId) return null;
  const license = await findLicenseByMetadata(
    LICENSE_METADATA_KEY.STRIPE_SUBSCRIPTION_ID,
    subscriptionId
  );
  return license ? { license, invoice } : null;
}

/** Ends the license only if the refunded charge paid for its current term (EULA §6(e)). */
async function handleFullRefund(
  charge: StripeCharge,
  livemode: boolean
): Promise<void> {
  const paid = await findPaidLicense(charge.payment_intent, livemode);
  if (!paid) return; // never issued a license
  const { license, invoice } = paid;
  if (!invoice) {
    await revokeRefundedLicense(license, charge.id);
    return;
  }
  const lastRenewalId = metadataString(
    license,
    LICENSE_METADATA_KEY.LAST_RENEWED_INVOICE_ID
  );
  const term = classifyRefundedInvoice(
    invoice,
    lastRenewalId ? await getInvoice(lastRenewalId, livemode) : null
  );
  if (term === REFUNDED_TERM.NOT_APPLIED_YET) {
    // Suspending now would leave the later invoice.paid extending a refunded term.
    throw new Error(
      `Refunded renewal invoice ${invoice.id} is not applied to license ${license.id} yet`
    );
  }
  const licenseEnded = term === REFUNDED_TERM.CURRENT;
  if (licenseEnded) await revokeRefundedLicense(license, charge.id);
  await sendSubscriptionRefundAlert({
    license,
    invoiceId: invoice.id,
    subscriptionId:
      invoice.parent?.subscription_details?.subscription ?? "unknown",
    licenseEnded,
  });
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
        if (invoice.billing_reason !== BILLING_REASON.RENEWAL) {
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
        await handleFullRefund(charge, event.livemode);
        return ok();
      }
      case STRIPE_EVENT.DISPUTE_CREATED: {
        const dispute = event.data.object as StripeDispute;
        const paid = await findPaidLicense(
          dispute.payment_intent,
          event.livemode
        );
        await sendDisputeAlert({
          disputeId: dispute.id,
          reason: dispute.reason,
          license: paid?.license ?? null,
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
