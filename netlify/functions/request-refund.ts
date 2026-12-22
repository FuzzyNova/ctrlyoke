// Receives the refund and withdrawal form at ctrlyoke.dev/refund/. It emails
// billing@ (a person issues the refund in the Stripe Dashboard) and sends the
// buyer a dated confirmation of what they submitted, which EU law requires for an
// online withdrawal. It never says whether a purchase was found.
//
// Required env vars: RESEND_API_KEY.
import {
  REFUND_RECEIVED_PATH,
  SITE_URL,
} from "../../src/license/CheckoutConstants";
import {
  STRIPE_PRODUCT,
  type StripeProduct,
} from "../../src/license/StripeConstants";
import { formatUtcDateTime } from "../lib/dates";
import { BILLING_EMAIL, escapeHtml, sendEmail } from "../lib/email";
import {
  parseRefundRequest,
  refundDueDate,
  type RefundRequest,
} from "../lib/refund-request";

/** Per-IP cap, because every accepted request sends two emails. */
export const config = {
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ["ip", "domain"] },
};

const PRODUCT_NAME: Readonly<Record<StripeProduct, string>> = {
  [STRIPE_PRODUCT.PRO]: "ctrlyoke Pro",
  [STRIPE_PRODUCT.ENTERPRISE]: "ctrlyoke Enterprise",
};

function requestDetails(request: RefundRequest, receivedAt: Date): string {
  return `<p>Name: ${escapeHtml(request.name)}<br>
Email: ${escapeHtml(request.email)}<br>
Purchase: ${PRODUCT_NAME[request.product]}<br>
Order or receipt number: ${escapeHtml(request.order) || "not given"}<br>
Received: ${formatUtcDateTime(receivedAt)}</p>`;
}

const errorPage = (message: string, status: number): Response =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Refund request not sent</title>
<body style="font-family:system-ui;max-width:36rem;margin:4rem auto;padding:0 1rem;">
<h1>Your request was not sent</h1>
<p>${escapeHtml(message)}</p>
<p>Go back and try again, or email <a href="mailto:${BILLING_EMAIL}">${BILLING_EMAIL}</a>.</p></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );

export default async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  const fields: Record<string, string> = {};
  try {
    for (const [key, value] of (await req.formData()).entries()) {
      if (typeof value === "string") fields[key] = value;
    }
  } catch {
    return errorPage("The form could not be read.", 400);
  }

  const received = Response.redirect(`${SITE_URL}${REFUND_RECEIVED_PATH}`, 303);
  const parsed = parseRefundRequest(fields);
  if (parsed.kind === "trapped") return received;
  if (parsed.kind === "invalid") return errorPage(parsed.error, 400);

  const { request } = parsed;
  const receivedAt = new Date();
  const details = requestDetails(request, receivedAt);
  try {
    // Ours goes first: if the buyer's copy fails, we still have the request.
    await sendEmail(
      BILLING_EMAIL,
      `[refund request] ${PRODUCT_NAME[request.product]}, pay by ${refundDueDate(receivedAt)}`,
      `${details}
<p>Check that this email address matches the purchase before refunding. If the request is within the
refund period, refund it in full in the Stripe Dashboard by <strong>${refundDueDate(receivedAt)}</strong>.</p>
<p>The webhook then ends the license. For Enterprise, also cancel the subscription.</p>`,
      request.email
    );
    await sendEmail(
      request.email,
      "We received your ctrlyoke refund request",
      `<p>Hi ${escapeHtml(request.name)},</p>
<p>We received your request to withdraw from your purchase and get a refund. Keep this email as your
confirmation.</p>
${details}
<p>If your purchase is within its refund period, we will refund the full amount to your original payment
method within 14 days. We will email you if we need anything else.</p>
<p>If you did not send this request, reply to this email and tell us.</p>`,
      BILLING_EMAIL
    );
  } catch (err) {
    console.error("request-refund error:", err);
    return errorPage("Something went wrong on our side.", 502);
  }
  return received;
};
