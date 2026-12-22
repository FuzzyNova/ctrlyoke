// Weekly scheduled function: compares Stripe's published list of countries where
// Managed Payments handles tax with TAX_COVERED_COUNTRIES, and emails billing@
// when they differ or the page can't be read. Silent when they match. Scheduled
// functions run only on the production deploy.
//
// Required env var: RESEND_API_KEY.
import { BILLING_EMAIL, sendEmail } from "../lib/email";
import {
  TAX_COVERAGE_PAGE_URL,
  coverageChange,
  coverageChangeEmail,
  coverageCheckFailedEmail,
  parseCoveredCountries,
  type InternalEmail,
} from "../lib/tax-countries";

export const config = { schedule: "0 16 * * 1" };

// Two tries fit well inside the 30 seconds Netlify gives a scheduled function.
const ATTEMPTS = 2;
const TIMEOUT_MS = 8000;

/** Stripe serves each docs page as Markdown at the same address plus `.md`. */
async function fetchCoveredCountries(): Promise<string[]> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const res = await fetch(`${TAX_COVERAGE_PAGE_URL}.md`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Stripe's page returned ${res.status}`);
      return parseCoveredCountries(await res.text());
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

async function problemToReport(): Promise<InternalEmail | null> {
  try {
    const published = await fetchCoveredCountries();
    const change = coverageChange(published);
    return change && coverageChangeEmail(change, published);
  } catch (err) {
    console.error("check-tax-countries: could not read the list:", err);
    return coverageCheckFailedEmail(
      err instanceof Error ? err.message : String(err)
    );
  }
}

export default async (): Promise<Response> => {
  const email = await problemToReport();
  if (!email) {
    console.log("check-tax-countries: Stripe's list matches ours");
    return new Response("OK");
  }
  await sendEmail(BILLING_EMAIL, email.subject, email.html);
  console.log(`check-tax-countries: emailed billing@ (${email.subject})`);
  return new Response("Reported");
};
