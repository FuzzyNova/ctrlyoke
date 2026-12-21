import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { describe, it } from "node:test";
import { verifyStripeSignature } from "./stripe-signature.ts";

const SECRET = "whsec_live";
const SANDBOX_SECRET = "whsec_sandbox";
const BODY = '{"id":"evt_1","type":"invoice.paid"}';
const NOW = 1_800_000_000;

const sign = (body, timestamp, secret) =>
  crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
const header = (timestamp, ...signatures) =>
  [`t=${timestamp}`, ...signatures.map((s) => `v1=${s}`)].join(",");

describe("verifyStripeSignature", () => {
  it("accepts a valid signature", () => {
    const h = header(NOW, sign(BODY, NOW, SECRET));
    assert.equal(verifyStripeSignature(BODY, h, [SECRET], NOW), true);
  });

  it("rejects a tampered body", () => {
    const h = header(NOW, sign(BODY, NOW, SECRET));
    assert.equal(verifyStripeSignature(`${BODY} `, h, [SECRET], NOW), false);
  });

  it("rejects a stale or future timestamp", () => {
    const stale = NOW - 301;
    assert.equal(
      verifyStripeSignature(
        BODY,
        header(stale, sign(BODY, stale, SECRET)),
        [SECRET],
        NOW
      ),
      false
    );
    const future = NOW + 301;
    assert.equal(
      verifyStripeSignature(
        BODY,
        header(future, sign(BODY, future, SECRET)),
        [SECRET],
        NOW
      ),
      false
    );
  });

  it("accepts any matching v1 entry during secret rotation", () => {
    const h = header(NOW, "00".repeat(32), sign(BODY, NOW, SECRET));
    assert.equal(verifyStripeSignature(BODY, h, [SECRET], NOW), true);
  });

  it("accepts either the live or the sandbox secret", () => {
    const h = header(NOW, sign(BODY, NOW, SANDBOX_SECRET));
    assert.equal(
      verifyStripeSignature(BODY, h, [SECRET, SANDBOX_SECRET], NOW),
      true
    );
    assert.equal(verifyStripeSignature(BODY, h, [SECRET], NOW), false);
  });

  it("rejects a missing or malformed header", () => {
    assert.equal(verifyStripeSignature(BODY, null, [SECRET], NOW), false);
    assert.equal(verifyStripeSignature(BODY, "garbage", [SECRET], NOW), false);
    assert.equal(verifyStripeSignature(BODY, `t=${NOW}`, [SECRET], NOW), false);
  });
});
