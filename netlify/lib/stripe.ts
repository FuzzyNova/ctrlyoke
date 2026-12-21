// Minimal Stripe REST client (Node `fetch`, no SDK) shared by the Netlify
// functions. Every request pins the API version so a Dashboard default change
// cannot alter payloads.
import {
  STRIPE_API_BASE_URL,
  STRIPE_API_VERSION,
} from "../../src/license/StripeConstants";
import { encodeStripeForm, type StripeFormValue } from "./stripe-form";

/**
 * The secret key for an event or request. `STRIPE_SECRET_KEY` is the key for
 * the deploy context (live in production, a sandbox key in previews). Sandbox
 * webhook events can also reach production, so `STRIPE_SANDBOX_SECRET_KEY`
 * serves those when set.
 */
function stripeSecretKey(livemode: boolean): string {
  const key =
    (!livemode && process.env.STRIPE_SANDBOX_SECRET_KEY) ||
    process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  return key;
}

async function stripeRequest<T>(
  method: "GET" | "POST",
  path: string,
  livemode: boolean,
  params: { [key: string]: StripeFormValue }
): Promise<T> {
  const query = encodeStripeForm(params);
  const url = `${STRIPE_API_BASE_URL}${path}${method === "GET" && query ? `?${query}` : ""}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${stripeSecretKey(livemode)}`,
      "Stripe-Version": STRIPE_API_VERSION,
      ...(method === "POST" && {
        "Content-Type": "application/x-www-form-urlencoded",
      }),
    },
    ...(method === "POST" && { body: query }),
  });
  if (!res.ok) {
    throw new Error(
      `Stripe ${method} ${path} failed: ${res.status} ${await res.text()}`
    );
  }
  return (await res.json()) as T;
}

export function stripeGet<T>(
  path: string,
  livemode: boolean,
  params: { [key: string]: StripeFormValue } = {}
): Promise<T> {
  return stripeRequest<T>("GET", path, livemode, params);
}

export function stripePost<T>(
  path: string,
  livemode: boolean,
  params: { [key: string]: StripeFormValue }
): Promise<T> {
  return stripeRequest<T>("POST", path, livemode, params);
}
