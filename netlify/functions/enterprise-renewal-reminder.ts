// Daily scheduled function: emails each Enterprise billing contact a renewal
// reminder 30 to 40 days before their subscription renews (ENTERPRISE_TERMS.md
// §4(b)); the merchant of record's own renewal email goes out only 7 to 15 days
// ahead. It becomes due at 40 days, so a failed run has ten days of retries. The
// text is in netlify/lib/renewal-reminder.ts. billing@ hears about every reminder
// that fails or goes out late.
//
// The subscription state it reads (status, renewal date) is written onto each
// Keygen license by stripe-webhook's customer.subscription.* handlers. A
// subscription that is cancelled, canceling, or otherwise not "active" will not
// renew, so it gets no reminder. `renewalNoticeSentFor` on the license makes the send idempotent per
// renewal date, so a re-run (or a missed day) never double-sends.
//
// Required env vars: KEYGEN_ADMIN_TOKEN, RESEND_API_KEY (see stripe-webhook.ts).
import { KEYGEN_ENTERPRISE_POLICY_ID } from "../../src/license/KeygenConstants";
import registry from "../../legal/versions.json";
import { ENTERPRISE_RENEWAL_NOTICE_DAYS } from "../../src/license/CheckoutConstants";
import { BILLING_EMAIL, sendEmail } from "../lib/email";
import {
  KEYGEN_INACTIVE_LICENSE_STATUSES,
  LICENSE_METADATA_KEY,
  SUBSCRIPTION_STATE,
  listLicensesForPolicy,
  metadataString,
  updateLicenseMetadata,
  type KeygenLicense,
} from "../lib/keygen";
import { sendReminderProblemAlert } from "../lib/license-fulfillment";
import { renewalDateWithin } from "../lib/renewal-date";
import {
  isLateReminder,
  renewalReminderEmail,
  termsChangedSince,
} from "../lib/renewal-reminder";
import { termsChangesSince } from "../lib/terms-changes";

export const config = { schedule: "0 15 * * *" };

/** The renewal date (`YYYY-MM-DD`) a license is due a reminder for, or null if none is due. */
function dueRenewalDate(license: KeygenLicense, now: number): string | null {
  const { status, suspended, expiry } = license.attributes;
  if (suspended || KEYGEN_INACTIVE_LICENSE_STATUSES.has(status)) return null;
  // Only subscription-backed licenses renew; a hand-issued license has no subscription.
  if (!metadataString(license, LICENSE_METADATA_KEY.STRIPE_SUBSCRIPTION_ID)) {
    return null;
  }
  // "canceling" (cancel at period end) is not "active": it will not renew.
  const subscriptionStatus = metadataString(
    license,
    LICENSE_METADATA_KEY.SUBSCRIPTION_STATUS
  );
  if (subscriptionStatus !== SUBSCRIPTION_STATE.ACTIVE) return null;
  const renewalDate = renewalDateWithin(
    metadataString(license, LICENSE_METADATA_KEY.SUBSCRIPTION_RENEWS_AT),
    expiry,
    now,
    ENTERPRISE_RENEWAL_NOTICE_DAYS.EARLIEST
  );
  return metadataString(
    license,
    LICENSE_METADATA_KEY.RENEWAL_NOTICE_SENT_FOR
  ) === renewalDate
    ? null
    : renewalDate;
}

/** Returns whether the reminder went out late. */
async function sendRenewalReminder(
  license: KeygenLicense,
  renewalDate: string,
  now: number
): Promise<boolean> {
  const email = metadataString(license, LICENSE_METADATA_KEY.BUYER_EMAIL);
  if (!email) {
    throw new Error(`Enterprise license ${license.id} has no buyer email`);
  }
  const price = metadataString(
    license,
    LICENSE_METADATA_KEY.SUBSCRIPTION_PRICE
  );
  if (!price) {
    throw new Error(`Enterprise license ${license.id} has no recorded price`);
  }
  const late = isLateReminder(renewalDate, now);
  const { subject, html } = renewalReminderEmail({
    buyerName: metadataString(license, LICENSE_METADATA_KEY.BUYER_NAME) ?? "",
    renewalDate,
    price,
    changes: termsChangesSince(
      termsChangedSince(renewalDate, license.attributes.created),
      registry.versions,
      registry.documents
    ),
    late,
  });
  await sendEmail(email, subject, html, BILLING_EMAIL);
  await updateLicenseMetadata(license, {
    [LICENSE_METADATA_KEY.RENEWAL_NOTICE_SENT_FOR]: renewalDate,
  });
  return late;
}

export default async (): Promise<Response> => {
  if (!process.env.KEYGEN_ADMIN_TOKEN || !process.env.RESEND_API_KEY) {
    console.error(
      "enterprise-renewal-reminder: missing required environment variables"
    );
    return new Response("Server misconfigured", { status: 500 });
  }
  const now = Date.now();
  const licenses = await listLicensesForPolicy(KEYGEN_ENTERPRISE_POLICY_ID);
  const problems: string[] = [];
  let sent = 0;
  let failed = 0;
  // One failing license must not block reminders for the others.
  for (const license of licenses) {
    const renewalDate = dueRenewalDate(license, now);
    if (!renewalDate) continue;
    try {
      const late = await sendRenewalReminder(license, renewalDate, now);
      sent++;
      if (late) {
        problems.push(
          `License ${license.id}, renewing ${renewalDate}: the reminder went out late, today.`
        );
      }
    } catch (err) {
      failed++;
      problems.push(
        `License ${license.id}, renewing ${renewalDate}: failed (${err instanceof Error ? err.message : String(err)}).`
      );
      console.error(
        `enterprise-renewal-reminder: license ${license.id} failed:`,
        err
      );
    }
  }
  if (problems.length > 0) await sendReminderProblemAlert(problems);
  console.log(
    `enterprise-renewal-reminder: ${licenses.length} licenses checked, ${sent} reminders sent, ${failed} failed`
  );
  return new Response(`sent ${sent}, failed ${failed}`, {
    status: failed > 0 ? 500 : 200,
  });
};
