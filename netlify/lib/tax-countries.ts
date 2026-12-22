// Which countries Stripe Managed Payments handles tax for, and the two billing@
// alerts about it: a paid order from a country that is not covered, and a change
// to Stripe's published list. Pure, so it is unit-tested.
import { TAX_COVERED_COUNTRIES } from "../../src/license/StripeConstants.ts";
import { escapeHtml } from "./email.ts";

export const TAX_COVERAGE_PAGE_URL =
  "https://docs.stripe.com/payments/managed-payments/tax-compliance";

/** The section of Stripe's page that lists the countries, up to the next `##` heading. */
const CROSS_BORDER_SECTION = /^### Cross-border sales[^\n]*\n([\s\S]*?)^## /m;
const COUNTRY_BULLET = /^- ([A-Z]{2})\s*$/gm;
/** Stripe says "more than 80 countries". Far fewer means the page's layout changed. */
const MIN_PLAUSIBLE_COUNTRIES = 50;

export interface InternalEmail {
  subject: string;
  html: string;
}

export function isTaxCovered(country: string | null | undefined): boolean {
  return Boolean(country) && TAX_COVERED_COUNTRIES.includes(country as string);
}

function countryLabel(code: string): string {
  try {
    const name = new Intl.DisplayNames(["en"], { type: "region" }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code; // not a well-formed region code
  }
}

/**
 * The covered countries listed on Stripe's page (its Markdown version), sorted.
 * Throws when the list can't be found, so a changed layout is reported instead
 * of being read as "every country was removed".
 */
export function parseCoveredCountries(markdown: string): string[] {
  const section = CROSS_BORDER_SECTION.exec(markdown)?.[1] ?? "";
  const codes = new Set(
    [...section.matchAll(COUNTRY_BULLET)].map(([, code]) => code)
  );
  if (codes.size < MIN_PLAUSIBLE_COUNTRIES) {
    throw new Error(
      `Found only ${codes.size} countries on Stripe's page, so its layout probably changed`
    );
  }
  return [...codes].sort();
}

export interface CoverageChange {
  added: string[];
  removed: string[];
}

/** How Stripe's list differs from ours, or null when they match. */
export function coverageChange(
  published: readonly string[],
  ours: readonly string[] = TAX_COVERED_COUNTRIES
): CoverageChange | null {
  const added = published.filter((code) => !ours.includes(code));
  const removed = ours.filter((code) => !published.includes(code));
  return added.length > 0 || removed.length > 0 ? { added, removed } : null;
}

/** The condition to paste into the Radar rule. The Dashboard takes it without "Block if". */
export function radarRuleCondition(countries: readonly string[]): string {
  const list = countries.map((code) => `'${code}'`).join(", ");
  return `is_missing(:billing_address_country:) OR NOT (:billing_address_country: IN (${list}))`;
}

/** Alert: a paid order from a country where the tax is ours to handle. */
export function uncoveredOrderEmail(order: {
  sessionId: string;
  paymentIntentId: string | null;
  subscriptionId: string | null;
  payerEmail: string;
  country: string | null | undefined;
  testMode: boolean;
}): InternalEmail {
  const { sessionId, paymentIntentId, subscriptionId, payerEmail, testMode } =
    order;
  const country = order.country ? countryLabel(order.country) : "no country";
  return {
    subject: `${testMode ? "[TEST] " : ""}Refund needed: paid order from ${country}`,
    html: `<p>An order was paid with a billing address in <strong>${escapeHtml(country)}</strong>, where Stripe does
not handle sales tax. Unless it is refunded, that tax is ours to register for, collect, and pay. The Radar rule
should have blocked this order.</p>
<p>Buyer: ${escapeHtml(payerEmail)}<br>
Checkout session: ${escapeHtml(sessionId)}<br>
Payment: ${escapeHtml(paymentIntentId ?? "see the subscription")}${
      subscriptionId ? `<br>\nSubscription: ${escapeHtml(subscriptionId)}` : ""
    }</p>
<p>What to do:</p>
<ol>
<li>In the Stripe Dashboard, search for the buyer's email and refund the payment in full. That suspends the
license and emails the buyer automatically.</li>
${subscriptionId ? "<li>Cancel the subscription, so it doesn't renew.</li>\n" : ""}<li>Reply to this email to tell the buyer why: we can't sell in their country yet.</li>
<li>Check that the Radar rule "Block countries without Managed Payments tax coverage" is still on.</li>
</ol>`,
  };
}

const countryList = (codes: readonly string[]): string =>
  escapeHtml(codes.map(countryLabel).join(", "));

/** Alert: Stripe's list of covered countries no longer matches ours. Repeats weekly until it does. */
export function coverageChangeEmail(
  change: CoverageChange,
  published: readonly string[]
): InternalEmail {
  const { added, removed } = change;
  return {
    subject: "Stripe changed the countries where it handles tax",
    html: `<p><a href="${TAX_COVERAGE_PAGE_URL}">Stripe's list</a> no longer matches ours.</p>
${added.length > 0 ? `<p><strong>Now covered:</strong> ${countryList(added)}. We are turning these buyers away for no reason.</p>\n` : ""}${removed.length > 0 ? `<p><strong>No longer covered:</strong> ${countryList(removed)}. Until the rule changes, tax on new orders from here is ours to handle.</p>\n` : ""}<p>What to do:</p>
<ol>
<li>While we use Radar Plus: in the Stripe Dashboard, open Radar, then Rules, and edit "Block countries without
Managed Payments tax coverage". Replace its condition with the text below. Do the same in the sandbox.</li>
<li>Ask your coding assistant to update <code>TAX_COVERED_COUNTRIES</code> in
<code>src/license/StripeConstants.ts</code> to match, and deploy. This email repeats every week until then.</li>
${removed.length > 0 ? "<li>Check whether any Enterprise customer is in a country that is no longer covered, before their next renewal.</li>\n" : ""}</ol>
<pre style="white-space:pre-wrap;">${escapeHtml(radarRuleCondition(published))}</pre>`,
  };
}

/** Alert: the weekly check could not read Stripe's list. */
export function coverageCheckFailedEmail(reason: string): InternalEmail {
  return {
    subject: "Could not check Stripe's list of tax countries",
    html: `<p>This week's check of <a href="${TAX_COVERAGE_PAGE_URL}">Stripe's list</a> of countries where it handles tax
failed: ${escapeHtml(reason)}.</p>
<p>Nothing changes for buyers. The check runs again next week. If this email comes two weeks in a row, ask your
coding assistant to fix <code>netlify/lib/tax-countries.ts</code>, because Stripe probably changed the page.</p>`,
  };
}
