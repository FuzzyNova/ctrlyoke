// The exact wording a buyer sees and agrees to at checkout, shared by the
// landing pages that show it and the `create-checkout` function that records it.
// The wording is approved legal text: never edit it without a new approval
// (legal/README.md), because the recorded text is the proof of what was agreed.
import {
  BUYER_INFORMATION_PATH,
  ENTERPRISE_CHECKOUT_FIELD,
  LINK_TERMS_URL,
} from "../../src/license/CheckoutConstants.ts";
import {
  STRIPE_PRODUCT,
  type StripeProduct,
} from "../../src/license/StripeConstants.ts";
import { formatLongDate } from "./dates.ts";
import {
  acceptedVersionsRecord,
  currentLegalVersion,
  type LegalDocumentId,
  type LegalVersionRegistry,
} from "./legal-versions.ts";

/**
 * One paragraph of the agreement, in the order the page shows it. In `text`,
 * `{eula}` and the like become a link to the document's current version,
 * `{link-terms}` and `{buyer-information}` other links, `{date}` the next charge
 * date, and `**…**` bold.
 */
export interface AgreementBlock {
  text: string;
  /** Set on a required checkbox: the value the page submits for it. */
  id?: string;
  /** The buyer field for a name typed next to the checkbox. */
  nameField?: typeof ENTERPRISE_CHECKOUT_FIELD.RENEWAL_SIGNER_NAME;
}

interface CheckoutAgreement {
  /** Every document shown, in the order the versions are recorded. */
  documents: readonly LegalDocumentId[];
  blocks: readonly AgreementBlock[];
}

const SELLER_NOTICE =
  "Fuzzy Nova sells and licenses ctrlyoke. Sold through Link, LLC is the merchant of record, and " +
  "{link-terms} apply to payment.";

export const CHECKOUT_AGREEMENTS: Readonly<
  Record<StripeProduct, CheckoutAgreement>
> = {
  [STRIPE_PRODUCT.PRO]: {
    documents: ["eula", "privacy"],
    blocks: [
      {
        text:
          "**ctrlyoke Pro: US$59, one time, plus sales tax, VAT, or GST at your location's rate** " +
          "(for example, US$70.80 in total with 20% UK VAT). It does not renew. Link may show the price in " +
          "your local currency, and you see the full total before you pay.",
      },
      { id: "terms", text: "I agree to the {eula}." },
      {
        id: "immediate-delivery",
        text:
          "Send my license key right away. If I am a consumer in the EU or UK, I agree that my statutory " +
          "14-day right to withdraw ends when the key is sent. The 30-day money-back guarantee and any " +
          "cooling-off right under Link's terms still apply.",
      },
      { text: `See the {buyer-information} and {privacy}. ${SELLER_NOTICE}` },
    ],
  },
  [STRIPE_PRODUCT.ENTERPRISE]: {
    documents: ["enterprise-terms", "eula", "privacy", "dpa"],
    blocks: [
      {
        text:
          "**ctrlyoke Enterprise: US$4,499 for one year, plus any applicable tax.** Link shows the full " +
          "total before you pay.",
      },
      {
        id: "terms",
        text:
          "This purchase is for business use, and I am authorized to bind the organization named above. On " +
          "its behalf, I agree to the {eula}, {enterprise-terms}, and {dpa}.",
      },
      {
        text:
          "**Automatic renewal.** This subscription renews every year for one year at US$4,499 plus any " +
          "applicable tax until you cancel. The next charge is on {date}. The price will not increase unless " +
          "you agree. To stop renewal, cancel in your Link account or email billing@ctrlyoke.dev before " +
          "{date}. We will email a reminder 30 to 40 days before each renewal. To get a full refund of a " +
          "renewal, email billing@ctrlyoke.dev within 30 days after the charge. Canceling in Link stops " +
          "future renewals but does not request a refund.",
      },
      {
        id: "renewal",
        text: "I agree to automatic renewal.",
        nameField: ENTERPRISE_CHECKOUT_FIELD.RENEWAL_SIGNER_NAME,
      },
      { text: `See the {privacy}. ${SELLER_NOTICE}` },
    ],
  },
};

const DOCUMENT_NAMES: Readonly<Record<LegalDocumentId, string>> = {
  eula: "ctrlyoke Commercial License",
  "enterprise-terms": "Enterprise Subscription Terms",
  privacy: "Privacy Policy",
  dpa: "Data Processing Agreement",
  cla: "Contributor License Agreement",
};

const OTHER_LINKS: Readonly<Record<string, { text: string; href: string }>> = {
  "buyer-information": {
    text: "Buyer Information",
    href: BUYER_INFORMATION_PATH,
  },
  "link-terms": { text: "Link's terms", href: LINK_TERMS_URL },
};

const DATE_TOKEN = "date";

/** A run of agreement text, with what a page needs to render it. */
export interface AgreementTextPart {
  text: string;
  strong?: boolean;
  /** Links to this document's current version. */
  document?: LegalDocumentId;
  /** Links here. */
  href?: string;
  /** The next charge date, which only the buyer's browser knows. */
  isDate?: boolean;
}

function isLegalDocumentId(value: string): value is LegalDocumentId {
  return value in DOCUMENT_NAMES;
}

function tokenPart(
  registry: LegalVersionRegistry,
  token: string
): AgreementTextPart {
  if (token === DATE_TOKEN) return { text: `{${DATE_TOKEN}}`, isDate: true };
  if (token in OTHER_LINKS) return { ...OTHER_LINKS[token] };
  if (isLegalDocumentId(token)) {
    return {
      text: `${DOCUMENT_NAMES[token]} ${currentLegalVersion(registry, token)}`,
      document: token,
    };
  }
  throw new Error(`Unknown token "{${token}}" in the checkout wording`);
}

/** Splits a block into plain, bold, and linked text. */
export function agreementTextParts(
  registry: LegalVersionRegistry,
  block: AgreementBlock
): AgreementTextPart[] {
  // A capture group makes split() keep what it matched, at the odd positions.
  return block.text
    .split(/\*\*(.+?)\*\*/)
    .flatMap((run, runIndex) =>
      run
        .split(/\{([a-z-]+)\}/)
        .map((piece, index): AgreementTextPart =>
          index % 2 === 0 ? { text: piece } : tokenPart(registry, piece)
        )
        .map((part) => (runIndex % 2 === 0 ? part : { ...part, strong: true }))
    )
    .filter((part) => part.text !== "");
}

/** One paragraph as the buyer read it. */
export interface ShownText {
  text: string;
  /** Whether it was a checkbox the buyer ticked. */
  ticked: boolean;
}

/** The whole agreement in page order, with versions and the charge date filled in. */
export function agreementTexts(
  registry: LegalVersionRegistry,
  product: StripeProduct,
  renewalDate?: string
): ShownText[] {
  return CHECKOUT_AGREEMENTS[product].blocks.map((block) => ({
    text: agreementTextParts(registry, block)
      .map((part) =>
        part.isDate && renewalDate ? formatLongDate(renewalDate) : part.text
      )
      .join(""),
    ticked: block.id !== undefined,
  }));
}

/** The ids of the boxes a buyer has to tick. */
export function requiredStatementIds(product: StripeProduct): string[] {
  return CHECKOUT_AGREEMENTS[product].blocks.flatMap(({ id }) =>
    id === undefined ? [] : [id]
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
 * cannot record text the buyer never saw. The charge date stays a placeholder
 * here, because the page sends it separately. Single-line, because a form post
 * rewrites line breaks.
 */
export function shownAgreement(
  registry: LegalVersionRegistry,
  product: StripeProduct
): string {
  return [
    agreementVersions(registry, product),
    ...agreementTexts(registry, product).map(({ text }) => text),
  ].join(" | ");
}
