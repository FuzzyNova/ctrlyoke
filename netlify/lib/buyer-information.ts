// The Buyer Information for ctrlyoke Pro, as HTML: the page at
// ctrlyoke.dev/buyer-information/ and, in full, part of the license-key email.
// This is approved legal text: never edit it without a new approval
// (legal/README.md). Links are absolute because the email needs them to be.
import { SELLER_PHONE } from "../../src/license/CheckoutConstants.ts";

export const BUYER_INFORMATION_TITLE = "Buyer information: ctrlyoke Pro";

const email = `<a href="mailto:billing@ctrlyoke.dev">billing@ctrlyoke.dev</a>`;

/** Everything below the title. */
export function buyerInformationHtml(
  phone: string | null = SELLER_PHONE
): string {
  return `<p><strong>Seller.</strong> Fuzzy Nova LLC, 5518 Roosevelt Ave, Austin, TX 78756, USA. Email ${email}.${phone ? ` Phone ${phone}.` : ""} Sold through Link, LLC, a Stripe affiliate, is the merchant of record and handles payment, tax, and receipts. Your card statement shows LINK.COM.</p>
<p><strong>Product.</strong> ctrlyoke Pro is a perpetual license key that unlocks the Pro features of the ctrlyoke software. It is a one-time purchase. It does not renew.</p>
<p><strong>Price.</strong> US$59, plus sales tax, VAT, or GST at your location's rate. For example, the total is US$70.80 with 20% UK VAT. Link may show and charge the price in your local currency. You see the full total, including tax, before you pay.</p>
<p><strong>Delivery.</strong> We email the license key to the address you use at checkout, normally within a few minutes.</p>
<p><strong>What you need.</strong> A computer that can run ctrlyoke, and at least one supported AI coding tool, which you get separately from its provider. See the <a href="https://ctrlyoke.dev/docs/">current requirements</a>. One Pro license activates on up to 10 machines.</p>
<p><strong>Updates.</strong> Updates within the major version you buy are free. Buying any 0.x version includes 1.x. We will make security updates available free of charge for at least two years after your purchase, or longer where the law requires it.</p>
<p><strong>30-day refund.</strong> You can get a full refund for any reason within 30 days after purchase. Use the <a href="https://ctrlyoke.dev/refund">refund and withdrawal form</a> or email ${email}.</p>
<p><strong>Consumers in the EU and UK.</strong> You have 14 days after purchase to withdraw from the contract without giving a reason. At checkout you ask us to send your license key right away and agree that this statutory right ends once the key is sent. Your license-key email confirms that request. Our 30-day refund still applies, and so does any cooling-off right under the <a href="https://link.com/terms#sold-through-link-terms">Sold through Link Terms</a>. To withdraw or ask for a refund, use <strong><a href="https://ctrlyoke.dev/refund">Withdraw from contract here</a></strong>, email us, or send the form below. We will acknowledge your request by email and refund the full amount to your original payment method within 14 days, at no cost to you.</p>
<p><strong>Legal guarantee.</strong> Digital content must conform to the contract. If it does not, you have the remedies that the consumer law of your country gives you. Nothing on this page or in our license limits those rights.</p>
<p><strong>Complaints.</strong> Email ${email}.</p>
<h2>Model withdrawal form</h2>
<p>You can use this form, but you do not have to.</p>
<blockquote>
<p>To Fuzzy Nova LLC, 5518 Roosevelt Ave, Austin, TX 78756, USA, ${email}:</p>
<p>I hereby give notice that I withdraw from my contract for the supply of the following digital content: ctrlyoke Pro.</p>
<p>Ordered on:</p>
<p>Name of consumer:</p>
<p>Address of consumer:</p>
<p>Signature of consumer (only if this form is sent on paper):</p>
<p>Date:</p>
</blockquote>`;
}
