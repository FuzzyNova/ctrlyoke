// Creates a Stripe Managed Payments Checkout Session server-side and returns what
// the page needs to open it. Before the buyer can pay, it saves the
// terms-acceptance record in our own storage under the session id
// (netlify/lib/acceptance-records.ts). The time, versions, and wording in it come
// from this function, never from the browser, and none of it goes to Stripe
// (PRIVACY.md §3.3).
// See dev/implemented/STRIPE_MANAGED_PAYMENTS_MIGRATION_PLAN.md §4.2.
//
// POST { product: "pro" | "enterprise", accepted: [ids], shown, renewalDate?, acceptance?: {...} }
//   JSON  -> 200 { url }, or with embedded: true
//            200 { clientSecret, publishableKey } for the on-page payment form
//   form  -> 303 redirect to the session (the no-JavaScript fallback)
//   409 when the page showed an older agreement than the deployed one
//
// Required env vars (Netlify site settings, never committed):
//   STRIPE_SECRET_KEY - restricted key: Checkout Sessions write, Prices read.
//                       A sandbox key in preview deploys, the live key in production.
import registry from "../../legal/versions.json";
import { FORM_CONTENT_TYPE } from "../../src/license/CheckoutConstants";
import {
  STRIPE_PRICE_IDS,
  STRIPE_PUBLISHABLE_KEYS,
  type StripeMode,
} from "../../src/license/StripeConstants";
import {
  acceptanceStore,
  saveAcceptanceRecord,
  type SessionRef,
} from "../lib/acceptance-records";
import {
  buildAcceptanceRecord,
  buildCheckoutSessionParams,
  parseCheckoutRequest,
  wantsEmbeddedCheckout,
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
  if (contentType.includes(FORM_CONTENT_TYPE)) {
    const form = await req.formData();
    const acceptance: Record<string, string> = {};
    for (const [key, value] of form.entries()) {
      if (typeof value === "string") acceptance[key] = value;
    }
    return {
      body: {
        product: acceptance.product,
        accepted: form.getAll("accepted"),
        shown: acceptance.shown,
        renewalDate: acceptance.renewalDate,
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
  const now = new Date();
  const parsed = parseCheckoutRequest(parsedBody.body, registry, now);
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status);

  const { request } = parsed;
  const mode = stripeModeForKey(secretKey);
  const priceId = STRIPE_PRICE_IDS[mode][request.product];
  if (!priceId) {
    console.error(
      `create-checkout: no ${mode} price id for ${request.product} in STRIPE_PRICE_IDS`
    );
    return json({ error: "Checkout is not available right now." }, 500);
  }

  try {
    const record = buildAcceptanceRecord(request, now, registry);
    const embedded = wantsEmbeddedCheckout(parsedBody.body);
    const session = await stripePost<
      SessionRef & { url?: string | null; client_secret?: string | null }
    >(
      "/checkout/sessions",
      mode === "live",
      buildCheckoutSessionParams(request.product, priceId, embedded)
    );
    // Must succeed before the buyer can pay: no payment without a record.
    await saveAcceptanceRecord(acceptanceStore(mode), session, record);
    if (embedded) {
      if (!session.client_secret)
        throw new Error("Stripe returned a session without a client secret");
      return json(
        {
          clientSecret: session.client_secret,
          publishableKey: STRIPE_PUBLISHABLE_KEYS[mode],
        },
        200
      );
    }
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
