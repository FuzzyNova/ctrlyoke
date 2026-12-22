// What a Stripe buyer's license-key email adds to the key: for Pro, the Buyer
// Information and confirmation of the immediate-delivery request; for
// Enterprise, what was agreed and a copy of the accepted terms
// (ENTERPRISE_TERMS.md §2).
import { readFile } from "node:fs/promises";
import { SITE_URL } from "../../src/license/CheckoutConstants.ts";
import { STRIPE_PRODUCT } from "../../src/license/StripeConstants.ts";
import type { AcceptanceRecord } from "./acceptance-records.ts";
import {
  BUYER_INFORMATION_TITLE,
  buyerInformationHtml,
} from "./buyer-information.ts";
import { formatUtcDateTime } from "./dates.ts";
import { escapeHtml, type EmailAttachment } from "./email.ts";
import type { LegalDocumentId, LegalDocumentInfo } from "./legal-versions.ts";

export interface PurchaseConfirmation {
  /** HTML that follows the license key. */
  html: string;
  attachments: EmailAttachment[];
}

interface AcceptedDocument {
  id: string;
  title: string;
  version: string;
  url: string;
}

/** The privacy policy is shown as a notice, not accepted as a contract document. */
const NOTICE_ONLY: LegalDocumentId = "privacy";

/** Reads the `eula@2.6; privacy@1.9` of a record, contract documents only. */
export function acceptedDocuments(
  versions: string,
  documents: readonly LegalDocumentInfo[]
): AcceptedDocument[] {
  return versions
    .split("; ")
    .map((entry) => entry.split("@"))
    .filter(([id]) => id !== NOTICE_ONLY)
    .map(([id, version]) => {
      const info = documents.find((document) => document.id === id);
      if (!info) throw new Error(`Unknown document in "${versions}"`);
      const url = `${SITE_URL}${info.route}${version}/`;
      return { id, title: info.title, version, url };
    });
}

/**
 * The accepted texts as attachments, from the archive that `netlify.toml`
 * bundles with the function. A missing file must not hold up a paid buyer's key,
 * so it only logs: the email always links to each version's permanent page.
 */
async function attachDocuments(
  documents: readonly AcceptedDocument[]
): Promise<EmailAttachment[]> {
  try {
    return await Promise.all(
      documents.map(async ({ id, version }) => ({
        filename: `ctrlyoke-${id}-${version}.txt`,
        content: await readFile(`legal/archive/${id}/${version}.md`, "base64"),
      }))
    );
  } catch (err) {
    console.error("purchase-confirmation: sent links without copies:", err);
    return [];
  }
}

/** `record` is null when the buyer skipped our checkout pages. */
export function proConfirmation(
  record: AcceptanceRecord | null
): PurchaseConfirmation {
  const request = record
    ? `<p>On ${formatUtcDateTime(new Date(record.acceptedAt))} you asked us to send your key immediately and agreed that any statutory right to withdraw would end when it was sent.</p>\n`
    : "";
  return {
    html: `${request}<hr>
<h1 style="font-size:1.3em;">${BUYER_INFORMATION_TITLE}</h1>
${buyerInformationHtml()}`,
    attachments: [],
  };
}

export async function enterpriseConfirmation(
  record: AcceptanceRecord,
  documents: readonly LegalDocumentInfo[]
): Promise<PurchaseConfirmation> {
  const accepted = acceptedDocuments(record.versions, documents);
  const attachments = await attachDocuments(accepted);
  const agreement = record.agreement
    .map(
      ({ text, ticked }) => `<p>${ticked ? "☑ " : ""}${escapeHtml(text)}</p>`
    )
    .join("\n");
  const copies = accepted
    .map(
      ({ title, version, url }) =>
        `<li><a href="${url}">${escapeHtml(title)} ${escapeHtml(version)}</a></li>`
    )
    .join("\n");
  return {
    html: `<hr>
<h1 style="font-size:1.3em;">What you agreed to</h1>
<p>Accepted on ${formatUtcDateTime(new Date(record.acceptedAt))}. Keep this email for your records.</p>
<blockquote>
${agreement}
</blockquote>
<p>Your accepted terms${attachments.length > 0 ? " are attached, and they" : ""} stay online at these addresses:</p>
<ul>
${copies}
</ul>`,
    attachments,
  };
}

/** What to add to the key email for a paid session. */
export async function purchaseConfirmation(
  isPro: boolean,
  record: AcceptanceRecord | null,
  documents: readonly LegalDocumentInfo[]
): Promise<PurchaseConfirmation> {
  if (isPro) {
    return proConfirmation(
      record?.product === STRIPE_PRODUCT.PRO ? record : null
    );
  }
  return record
    ? enterpriseConfirmation(record, documents)
    : { html: "", attachments: [] };
}
