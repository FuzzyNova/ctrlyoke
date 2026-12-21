// Verifies the `Stripe-Signature` header without the Stripe SDK. The header is
// `t=<unix seconds>,v1=<hex>[,v1=<hex>...]`; each `v1` is the HMAC-SHA256 of
// `${t}.${rawBody}` under a webhook signing secret. Stripe sends several `v1`
// entries while a secret is being rotated.
import * as crypto from "node:crypto";

/** Stripe's own libraries reject a timestamp more than 5 minutes off. */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

function parseSignatureHeader(header: string): {
  timestamp: number | null;
  signatures: string[];
} {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "t" && /^\d+$/.test(value)) timestamp = Number(value);
    else if (key === "v1" && value) signatures.push(value);
  }
  return { timestamp, signatures };
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * True when any `v1` signature matches any of `secrets` and the timestamp is
 * within tolerance. Several secrets are accepted because the sandbox and live
 * webhook endpoints have separate signing secrets.
 */
export function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secrets: readonly string[],
  nowSeconds: number = Math.floor(Date.now() / 1000),
  toleranceSeconds: number = STRIPE_SIGNATURE_TOLERANCE_SECONDS
): boolean {
  if (!header) return false;
  const { timestamp, signatures } = parseSignatureHeader(header);
  if (timestamp === null || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;
  const signedPayload = `${timestamp}.${rawBody}`;
  return secrets.some((secret) => {
    const expected = crypto
      .createHmac("sha256", secret)
      .update(signedPayload)
      .digest("hex");
    return signatures.some((signature) =>
      constantTimeEqual(expected, signature)
    );
  });
}
