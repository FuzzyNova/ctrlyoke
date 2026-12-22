// Which Enterprise documents changed since a customer's last renewal reminder. An
// updated document applies to a renewal only if the reminder describes its material
// changes and links to it (ENTERPRISE_TERMS.md §13(b)).
import { SITE_URL } from "../../src/license/CheckoutConstants.ts";
import type { LegalDocumentInfo } from "./legal-versions.ts";

/**
 * A plain-language summary of the material changes in each version published
 * after the first ones sold through Stripe, keyed `eula@2.7`. A new version of
 * these documents fails `terms-changes.test.mjs` until it has one. Write "No
 * material changes." when that is true.
 */
export const TERMS_CHANGE_SUMMARIES: Readonly<Record<string, string>> = {};

/** The first versions an Enterprise customer could accept through Stripe. */
const FIRST_VERSIONS: Readonly<Record<string, string>> = {
  eula: "2.6",
  "enterprise-terms": "1.2",
  dpa: "1.1",
};

export interface PublishedVersion {
  document: string;
  version: string;
  /** `YYYY-MM-DD` */
  published: string;
}

/** Every version later than the first ones, oldest first. */
export function laterVersions(
  versions: readonly PublishedVersion[]
): PublishedVersion[] {
  return Object.entries(FIRST_VERSIONS).flatMap(([document, first]) => {
    const history = versions.filter((entry) => entry.document === document);
    const start = history.findIndex((entry) => entry.version === first);
    return start === -1 ? [] : history.slice(start + 1);
  });
}

export interface TermsChange {
  title: string;
  version: string;
  url: string;
  summary: string;
}

/**
 * The versions published on or after `since`, with their summaries. Repeating a
 * change the customer has already seen is harmless; leaving one out is not.
 */
export function termsChangesSince(
  since: string,
  versions: readonly PublishedVersion[],
  documents: readonly LegalDocumentInfo[],
  summaries: Readonly<Record<string, string>> = TERMS_CHANGE_SUMMARIES
): TermsChange[] {
  return laterVersions(versions)
    .filter(({ published }) => published >= since)
    .map(({ document, version }) => {
      const info = documents.find(({ id }) => id === document);
      const summary = summaries[`${document}@${version}`];
      if (!info || !summary) {
        throw new Error(`No change summary for ${document}@${version}`);
      }
      return {
        title: info.title,
        version,
        url: `${SITE_URL}${info.route}${version}/`,
        summary,
      };
    });
}
