// The exact wording a buyer agrees to at checkout, shared by the landing pages
// that show it and the `create-checkout` function that records it. A change here
// needs counsel's approval first: the recorded text is the proof of what was
// agreed.
import {
  STRIPE_PRODUCT,
  type StripeProduct,
} from "../../src/license/StripeConstants.ts";
import {
  acceptedVersionsRecord,
  currentLegalVersion,
  type LegalDocumentId,
  type LegalVersionRegistry,
} from "./legal-versions.ts";

/** One required checkbox. `{eula}` and the like become the document's name and version. */
interface AgreementStatement {
  /** The checkbox value the page submits. */
  id: string;
  text: string;
}

interface CheckoutAgreement {
  /** Every document the statements name, in the order the versions are recorded. */
  documents: readonly LegalDocumentId[];
  statements: readonly AgreementStatement[];
}

export const CHECKOUT_AGREEMENTS: Readonly<
  Record<StripeProduct, CheckoutAgreement>
> = {
  [STRIPE_PRODUCT.PRO]: {
    documents: ["eula", "privacy"],
    statements: [
      {
        id: "terms",
        text: "I accept the {eula} and acknowledge the {privacy}.",
      },
    ],
  },
  [STRIPE_PRODUCT.ENTERPRISE]: {
    documents: ["enterprise-terms", "eula", "privacy", "dpa"],
    statements: [
      {
        id: "terms",
        text:
          "I am authorized to bind the organization named above, and on its behalf I accept the " +
          "{enterprise-terms}, the {eula}, and the {dpa}, and acknowledge the {privacy}. " +
          "This purchase is for business use. The subscription renews every year until cancelled.",
      },
    ],
  },
};

const DOCUMENT_NAMES: Readonly<Record<LegalDocumentId, string>> = {
  eula: "ctrlyoke Commercial License (EULA)",
  "enterprise-terms": "Enterprise Terms",
  privacy: "Privacy Policy",
  dpa: "Data Processing Agreement",
  cla: "Contributor License Agreement",
};

/** A run of statement text. `document` is set on the parts a page renders as links. */
export interface AgreementTextPart {
  text: string;
  document?: LegalDocumentId;
}

function isLegalDocumentId(value: string): value is LegalDocumentId {
  return value in DOCUMENT_NAMES;
}

/** Splits a statement into plain text and named document versions. */
export function agreementTextParts(
  registry: LegalVersionRegistry,
  statement: AgreementStatement
): AgreementTextPart[] {
  // The capture group makes split() keep the ids, at the odd positions.
  return statement.text
    .split(/\{([a-z-]+)\}/)
    .map((piece, index): AgreementTextPart => {
      if (index % 2 === 0) return { text: piece };
      if (!isLegalDocumentId(piece)) {
        throw new Error(`Unknown document "${piece}" in a checkout statement`);
      }
      return {
        text: `${DOCUMENT_NAMES[piece]} ${currentLegalVersion(registry, piece)}`,
        document: piece,
      };
    })
    .filter((part) => part.text !== "");
}

/** Every statement for a product as the buyer reads it, with versions filled in. */
export function agreementStatementTexts(
  registry: LegalVersionRegistry,
  product: StripeProduct
): string[] {
  return CHECKOUT_AGREEMENTS[product].statements.map((statement) =>
    agreementTextParts(registry, statement)
      .map((part) => part.text)
      .join("")
  );
}

/** `eula@2.3; privacy@1.7` for the documents a product's checkout names. */
export function agreementVersions(
  registry: LegalVersionRegistry,
  product: StripeProduct
): string {
  return acceptedVersionsRecord(
    registry,
    CHECKOUT_AGREEMENTS[product].documents
  );
}

/**
 * What a page submits to say which agreement it displayed. `create-checkout`
 * compares it with its own, so a tab left open across a legal or wording change
 * cannot record text the buyer never saw. Single-line, because a form post
 * rewrites line breaks.
 */
export function shownAgreement(
  registry: LegalVersionRegistry,
  product: StripeProduct
): string {
  return [
    agreementVersions(registry, product),
    ...agreementStatementTexts(registry, product),
  ].join(" | ");
}
