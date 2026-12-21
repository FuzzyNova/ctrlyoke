// Creates a Stripe Managed Payments Checkout Session server-side and returns its
// URL. Creating the session here (not a Payment Link) lets the server stamp the
// terms-acceptance record onto the order: the timestamp, the legal versions, and
// the acceptance method come from this function, never from the browser. For
// Enterprise that order is the acceptance record (ENTERPRISE_TERMS.md §2,
// PRIVACY.md §3.3). See dev/backlog/STRIPE_MANAGED_PAYMENTS_MIGRATION_PLAN.md §4.2.
//
// POST { product: "pro" | "enterprise", accepted: true, acceptance?: {...} }
//   JSON  -> 200 { url }
//   form  -> 303 redirect to the session (the no-JavaScript fallback)
//
// Required env vars (Netlify site settings, never committed):
//   STRIPE_SECRET_KEY - restricted key: Checkout Sessions write, Prices read.
//                       A sandbox key in preview deploys, the live key in production.
import registry from "../../legal/versions.json";
import { CHECKOUT_FORM_CONTENT_TYPE } from "../../src/license/CheckoutConstants";
import {
  STRIPE_PRICE_IDS,
  type StripeMode,
} from "../../src/license/StripeConstants";
import {
  buildCheckoutMetadata,
  buildCheckoutSessionParams,
  parseCheckoutRequest,
} from "../lib/checkout-request";
import { stripePost } from "../lib/stripe";

/**
 * Per-IP cap so the endpoint cannot be used to spam session creation. The
 * function is served at its default `/.netlify/functions/create-checkout`
 * (CREATE_CHECKOUT_FUNCTION_PATH); a custom path cannot live under /.netlify.
 */
export const config = {
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ["ip", "domain"] },
};

/** A test-mode secret key (`sk_test_`/`rk_test_`) creates sandbox sessions. */
function stripeModeForKey(key: string): StripeMode {
  return /^(sk|rk)_test_/.test(key) ? "sandbox" : "live";
}

const json = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function readBody(
  req: Request
): Promise<{ body: unknown; isForm: boolean }> {
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes(CHECKOUT_FORM_CONTENT_TYPE)) {
    const form = await req.formData();
    const acceptance: Record<string, string> = {};
    for (const [key, value] of form.entries()) {
      if (typeof value === "string") acceptance[key] = value;
    }
    return {
      body: {
        product: acceptance.product,
        accepted: acceptance.accepted,
        acceptance,
      },
      isForm: true,
    };
  }
  return { body: await req.json(), isForm: false };
}

export default async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    console.error("create-checkout: STRIPE_SECRET_KEY is not set");
    return json({ error: "Checkout is not available right now." }, 500);
  }

  let parsedBody: { body: unknown; isForm: boolean };
  try {
    parsedBody = await readBody(req);
  } catch {
    return json({ error: "Invalid request body." }, 400);
  }
  const parsed = parseCheckoutRequest(parsedBody.body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const { request } = parsed;
  const priceId =
    STRIPE_PRICE_IDS[stripeModeForKey(secretKey)][request.product];
  if (!priceId) {
    console.error(
      `create-checkout: no ${stripeModeForKey(secretKey)} price id for ${request.product} in STRIPE_PRICE_IDS`
    );
    return json({ error: "Checkout is not available right now." }, 500);
  }

  try {
    const metadata = buildCheckoutMetadata(request, new Date(), registry);
    const session = await stripePost<{ url?: string }>(
      "/checkout/sessions",
      stripeModeForKey(secretKey) === "live",
      buildCheckoutSessionParams(request, metadata, priceId)
    );
    if (!session.url)
      throw new Error("Stripe returned a session without a url");
    return parsedBody.isForm
      ? Response.redirect(session.url, 303)
      : json({ url: session.url }, 200);
  } catch (err) {
    console.error("create-checkout error:", err);
    return json({ error: "Could not start checkout. Please try again." }, 502);
  }
};
