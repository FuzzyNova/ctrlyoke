// Provider-agnostic license operations shared by the Lemon Squeezy and Stripe
// webhooks: issue a Keygen license and email the key, suspend a refunded
// license, extend a renewed one, and the internal alerts. Each adapter finds
// the license by its own correlation id and passes it in.
import {
  BILLING_EMAIL,
  SALES_EMAIL,
  SUPPORT_EMAIL,
  escapeHtml,
  sendEmail,
} from "./email";
import type { AcceptanceRecord } from "./acceptance-records";
import type { PurchaseConfirmation } from "./purchase-confirmation";
import {
  LICENSE_METADATA_KEY,
  keygenFetch,
  metadataString,
  updateLicenseMetadata,
  type KeygenLicense,
} from "./keygen";

export interface NewLicenseRequest {
  policyId: string;
  buyerEmail: string;
  buyerName: string;
  /** Provider correlation ids written to the license metadata (idempotency keys). */
  providerMetadata: Record<string, string>;
}

export async function createLicense(
  request: NewLicenseRequest
): Promise<KeygenLicense> {
  const res = await keygenFetch("/licenses", {
    method: "POST",
    body: JSON.stringify({
      data: {
        type: "licenses",
        attributes: {
          metadata: {
            ...request.providerMetadata,
            [LICENSE_METADATA_KEY.BUYER_EMAIL]: request.buyerEmail,
            [LICENSE_METADATA_KEY.BUYER_NAME]: request.buyerName,
          },
        },
        relationships: {
          policy: { data: { type: "policies", id: request.policyId } },
        },
      },
    }),
  });
  if (!res.ok) {
    throw new Error(
      `Keygen license creation failed: ${res.status} ${await res.text()}`
    );
  }
  const body = (await res.json()) as { data: KeygenLicense };
  return body.data;
}

/**
 * Suspend a fully refunded purchase's license and email the buyer a refund
 * confirmation. A refund for a purchase that never issued a license (`null`)
 * is a no-op.
 *
 * `refundId` (the refunded order, invoice, or charge id) makes the email
 * idempotent: it is recorded on the license only after a successful send, so a
 * retried webhook re-suspends harmlessly and re-sends only if the earlier send
 * failed.
 */
export async function revokeRefundedLicense(
  license: KeygenLicense | null,
  refundId: string
): Promise<void> {
  if (!license) return;
  const res = await keygenFetch(`/licenses/${license.id}/actions/suspend`, {
    method: "POST",
  });
  // 400 == already suspended (a retried refund webhook); anything else is a real failure.
  if (!res.ok && res.status !== 400) {
    throw new Error(
      `Keygen license suspend failed: ${res.status} ${await res.text()}`
    );
  }
  if (
    metadataString(license, LICENSE_METADATA_KEY.REFUND_NOTIFIED_ID) ===
    refundId
  ) {
    return;
  }
  const email = metadataString(license, LICENSE_METADATA_KEY.BUYER_EMAIL);
  if (email) {
    await sendRefundEmail(
      email,
      metadataString(license, LICENSE_METADATA_KEY.BUYER_NAME) ?? ""
    );
  }
  await updateLicenseMetadata(license, {
    [LICENSE_METADATA_KEY.REFUND_NOTIFIED_ID]: refundId,
  });
}

/** Extend a license by one term for a paid renewal invoice; idempotent on the invoice id. */
export async function renewLicense(
  license: KeygenLicense,
  invoiceId: string
): Promise<void> {
  if (
    metadataString(license, LICENSE_METADATA_KEY.LAST_RENEWED_INVOICE_ID) ===
    invoiceId
  ) {
    return; // retried webhook for a renewal invoice we already applied
  }
  const res = await keygenFetch(`/licenses/${license.id}/actions/renew`, {
    method: "POST",
  });
  if (!res.ok) {
    throw new Error(
      `Keygen license renew failed: ${res.status} ${await res.text()}`
    );
  }
  await updateLicenseMetadata(license, {
    [LICENSE_METADATA_KEY.LAST_RENEWED_INVOICE_ID]: invoiceId,
  });
}

/** `confirmation` follows the key. Only the Stripe checkout has one. */
export async function sendLicenseEmail(
  email: string,
  name: string,
  licenseKey: string,
  confirmation?: PurchaseConfirmation
): Promise<void> {
  await sendEmail(
    email,
    "Your ctrlyoke license key",
    `<p>Hi ${escapeHtml(name) || "there"},</p>
<p>Thanks for purchasing ctrlyoke! Your license key is:</p>
<p style="font-size:1.2em;font-weight:bold;">${escapeHtml(licenseKey)}</p>
<p>To activate it, open the ctrlyoke dashboard (in VS Code, or the page <code>ctrlyoke server</code> opens),
go to <strong>Settings → License</strong>, and paste the key under <strong>Activate with license key</strong>.
For a machine with no network access, use the <a href="https://ctrlyoke.dev/license/offline/">offline license file generator</a>.</p>
<p>Need help? Reply to this email or reach out to ${SUPPORT_EMAIL}.</p>
${confirmation?.html ?? ""}`,
    undefined,
    confirmation?.attachments
  );
}

async function sendRefundEmail(email: string, name: string): Promise<void> {
  await sendEmail(
    email,
    "Your ctrlyoke refund has been processed",
    `<p>Hi ${escapeHtml(name) || "there"},</p>
<p>Your ctrlyoke refund has been processed. It can take up to 10 days to appear on your statement.</p>
<p>The license key from this purchase has been deactivated. ctrlyoke's free features keep working as before.</p>
<p>Questions about the refund? Reply to this email or reach out to ${BILLING_EMAIL}.</p>`,
    BILLING_EMAIL
  );
}

/**
 * The long-term copy of a paid order's acceptance record, kept in the billing@
 * mailbox (PRIVACY.md §3.3 and §8). Never include the license key.
 */
export async function sendAcceptanceRecordEmail(options: {
  record: AcceptanceRecord;
  sessionId: string;
  licenseId: string;
  /** The email the buyer paid with, which can differ from the signer's. */
  payerEmail: string;
  testMode: boolean;
}): Promise<void> {
  const { record, sessionId, licenseId, payerEmail, testMode } = options;
  const contents = JSON.stringify(
    { ...record, stripeCheckoutSessionId: sessionId, licenseId, payerEmail },
    null,
    2
  );
  await sendEmail(
    BILLING_EMAIL,
    `${testMode ? "[TEST] " : ""}[acceptance record] ctrlyoke ${record.product} ${sessionId}`,
    `<p>Keep this email. It is the only record of what this buyer agreed to at checkout. Delete it four
years after the license ends (PRIVACY.md §8).</p>
<pre style="white-space:pre-wrap;">${escapeHtml(contents)}</pre>`
  );
}

/** Internal alert: a Stripe purchase has no stored acceptance record. */
export async function sendNoAcceptanceRecordAlert(options: {
  sessionId: string;
  payerEmail: string;
  testMode: boolean;
}): Promise<void> {
  const { sessionId, payerEmail, testMode } = options;
  await sendEmail(
    BILLING_EMAIL,
    `${testMode ? "[TEST] " : ""}Paid order ${sessionId} has no terms-acceptance record`,
    `<p><strong>${escapeHtml(sessionId)}</strong> was paid without going through our checkout pages (for
example, through a Dashboard payment link), so nothing shows what the buyer accepted. The license was
issued as usual.</p>
<p>Buyer: ${escapeHtml(payerEmail)}</p>
<p>Email the buyer to get the terms accepted. For Enterprise, also get the legal entity's name and
business address. If a payment link was used, turn it off.</p>`,
    payerEmail
  );
}

/** Internal alert: what a person still has to do after a subscription charge is fully refunded. */
export async function sendSubscriptionRefundAlert(options: {
  license: KeygenLicense;
  invoiceId: string;
  subscriptionId: string;
  /** Whether the refund paid for the current term, so the license was suspended. */
  licenseEnded: boolean;
}): Promise<void> {
  const { license, invoiceId, subscriptionId, licenseEnded } = options;
  await sendEmail(
    BILLING_EMAIL,
    licenseEnded
      ? `Refunded Enterprise term: cancel subscription ${subscriptionId}`
      : `Refund of ${invoiceId} did not end an Enterprise license`,
    `<p>Invoice <strong>${escapeHtml(invoiceId)}</strong> was fully refunded.
Keygen license: <strong>${escapeHtml(license.id)}</strong>.
Buyer: ${escapeHtml(metadataString(license, LICENSE_METADATA_KEY.BUYER_EMAIL) ?? "unknown")}.</p>
${
  licenseEnded
    ? `<p>It paid for the current term, so the license was suspended. A refund does not stop future charges:
make sure subscription <strong>${escapeHtml(subscriptionId)}</strong> is canceled in the Stripe Dashboard.</p>`
    : `<p>It did not pay for the current term, so the license was left active. If this refund was meant to end
the license, suspend it in the Keygen dashboard and cancel subscription
<strong>${escapeHtml(subscriptionId)}</strong> in the Stripe Dashboard.</p>`
}`
  );
}

/** Internal alert: renewal reminders that went out late or not at all. */
export async function sendReminderProblemAlert(
  problems: readonly string[]
): Promise<void> {
  await sendEmail(
    BILLING_EMAIL,
    "Enterprise renewal reminders need attention",
    `<p>Today's renewal reminders had these problems:</p>
<ul>
${problems.map((problem) => `<li>${escapeHtml(problem)}</li>`).join("\n")}
</ul>
<p>A failed reminder is retried every day. If one still hasn't gone out 30 days before the renewal, email the
customer by hand the same day. A late reminder extends the customer's 30-day refund period, so refund a request
made within 30 days after it (Enterprise Terms §4(b)).</p>`
  );
}

/** Internal alert: an Enterprise order reached us without a complete terms-acceptance record. */
export async function sendMissingAcceptanceAlert(options: {
  /** Where the order lives, e.g. "Lemon Squeezy order 123". */
  orderLabel: string;
  buyerEmail: string;
  buyerName: string;
  missingFields: string[];
  testMode: boolean;
}): Promise<void> {
  const { orderLabel, buyerEmail, buyerName, missingFields, testMode } =
    options;
  await sendEmail(
    SALES_EMAIL,
    `${testMode ? "[TEST] " : ""}Enterprise order ${orderLabel} has no terms-acceptance record`,
    `<p><strong>${escapeHtml(orderLabel)}</strong> bought ctrlyoke Enterprise without the
checkout data from ctrlyoke.dev/enterprise/checkout, so there is no record of the Enterprise Terms being
accepted on behalf of a named legal entity. The license was issued and emailed as usual.</p>
<p>Buyer: ${escapeHtml(buyerName)} &lt;${escapeHtml(buyerEmail)}&gt;<br>
Missing fields: ${missingFields.map(escapeHtml).join(", ")}</p>
<p>Follow up with the buyer to get the Enterprise Terms accepted (or a signed Order) and the legal
entity's name and business address. See RELEASE_CHECKLIST.md §4.4 item 5.</p>`,
    buyerEmail
  );
}

/** Internal alert: a card dispute on a purchase. An open dispute never affects the license (EULA §6(e)). */
export async function sendDisputeAlert(options: {
  disputeId: string;
  reason: string;
  license: KeygenLicense | null;
  testMode: boolean;
}): Promise<void> {
  const { disputeId, reason, license, testMode } = options;
  const buyer = license
    ? `${escapeHtml(metadataString(license, LICENSE_METADATA_KEY.BUYER_NAME) ?? "unknown")} &lt;${escapeHtml(metadataString(license, LICENSE_METADATA_KEY.BUYER_EMAIL) ?? "unknown")}&gt;`
    : "unknown";
  await sendEmail(
    BILLING_EMAIL,
    `${testMode ? "[TEST] " : ""}Dispute ${disputeId} on a ctrlyoke purchase`,
    `<p>A buyer disputed a charge (reason: ${escapeHtml(reason)}). Respond in the Stripe Dashboard before the deadline.</p>
<p>Keygen license: ${license ? `<strong>${escapeHtml(license.id)}</strong>` : "none found for this charge"}<br>
Buyer: ${buyer}</p>
<p>Leave the license active while the dispute is open. If the bank decides against us and the payment is
gone for good, suspend the license in the Keygen dashboard and tell the buyer. For Enterprise, do that only
if the disputed charge paid for the current term.</p>`
  );
}
