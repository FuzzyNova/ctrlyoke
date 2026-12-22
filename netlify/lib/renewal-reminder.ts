// The Enterprise renewal reminder's text and timing (ENTERPRISE_TERMS.md §4(b)
// and §13(b)). Pure, so it is unit-tested.
import {
  ENTERPRISE_RENEWAL_NOTICE_DAYS,
  SITE_URL,
} from "../../src/license/CheckoutConstants.ts";
import { CUSTOMER_PORTAL_URL } from "../../src/license/StripeConstants.ts";
import { formatLongDate, isoDate } from "./dates.ts";
import { BILLING_EMAIL, escapeHtml } from "./email.ts";
import type { TermsChange } from "./terms-changes.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether a reminder sent now misses the promised notice. */
export function isLateReminder(renewalDate: string, now: number): boolean {
  return (
    Date.parse(renewalDate) - now <
    ENTERPRISE_RENEWAL_NOTICE_DAYS.LATEST * DAY_MS
  );
}

/**
 * From when terms changes belong in the reminder for `renewalDate`: the earliest
 * day last year's reminder could have gone out, or the purchase if that is later.
 */
export function termsChangedSince(
  renewalDate: string,
  licenseCreated: string
): string {
  const lastReminder = new Date(renewalDate);
  lastReminder.setUTCFullYear(lastReminder.getUTCFullYear() - 1);
  lastReminder.setUTCDate(
    lastReminder.getUTCDate() - ENTERPRISE_RENEWAL_NOTICE_DAYS.EARLIEST
  );
  const purchase = isoDate(new Date(licenseCreated));
  const reminder = isoDate(lastReminder);
  return purchase > reminder ? purchase : reminder;
}

/** `449900, "usd"` as `US$4,499`. */
export function formatPrice(minorUnits: number, currency: string): string {
  const code = currency.toUpperCase();
  const format = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: code,
    currencyDisplay: code === "USD" ? "symbol" : "code",
  });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  const text = format.format(minorUnits / 10 ** digits).replace(/\.00$/, "");
  return code === "USD" ? `US${text}` : text;
}

export interface RenewalReminder {
  buyerName: string;
  /** `YYYY-MM-DD` */
  renewalDate: string;
  /** From formatPrice, before tax. */
  price: string;
  changes: readonly TermsChange[];
  late: boolean;
}

function changesHtml(changes: readonly TermsChange[]): string {
  if (changes.length === 0) return "";
  const items = changes
    .map(
      ({ title, version, url, summary }) =>
        `<li><a href="${url}">${escapeHtml(title)} ${escapeHtml(version)}</a>: ${escapeHtml(summary)}</li>`
    )
    .join("\n");
  return `<p><strong>Updated terms.</strong> These versions apply from this renewal:</p>
<ul>
${items}
</ul>
<p>If you don't accept them, cancel before the renewal date, or get a full refund of the renewal as described
below.</p>
`;
}

export function renewalReminderEmail(reminder: RenewalReminder): {
  subject: string;
  html: string;
} {
  const date = formatLongDate(reminder.renewalDate);
  const lateNotice = reminder.late
    ? `<p><strong>This reminder is late.</strong> We promised it at least ${ENTERPRISE_RENEWAL_NOTICE_DAYS.LATEST} days before the renewal. Your 30 days to
get a full refund of this renewal therefore start on the day of the renewal charge or the day we sent this
email, whichever is later.</p>
`
    : "";
  return {
    subject: `Your ctrlyoke Enterprise subscription renews on ${date}`,
    html: `<p>Hi ${escapeHtml(reminder.buyerName) || "there"},</p>
<p>Your ctrlyoke Enterprise subscription renews automatically on <strong>${date}</strong> for one more year. The
payment method on file will be charged <strong>${escapeHtml(reminder.price)}</strong> plus any applicable tax.</p>
${lateNotice}<p><strong>To stop the renewal,</strong> cancel before ${date} in your Link account at
<a href="${CUSTOMER_PORTAL_URL}">${CUSTOMER_PORTAL_URL}</a>, or email ${BILLING_EMAIL}. Your license keeps working until
the end of the current term.</p>
${changesHtml(reminder.changes)}<p><strong>To get a full refund of the renewal,</strong> email ${BILLING_EMAIL} within 30 days after ${reminder.late ? "the charge or this email, whichever is later" : "the charge"}. You
don't need a reason. Canceling in Link stops future renewals but does not request a refund.</p>
<p>Your current terms: <a href="${SITE_URL}/enterprise-terms/">Enterprise Subscription Terms</a>,
<a href="${SITE_URL}/terms/">Commercial License</a>, and <a href="${SITE_URL}/dpa/">Data Processing Agreement</a>.</p>
<p>Questions? Reply to this email.</p>`,
  };
}
