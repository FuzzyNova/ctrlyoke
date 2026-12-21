import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCheckoutMetadata,
  buildCheckoutSessionParams,
  missingEnterpriseAcceptanceFields,
  parseCheckoutRequest,
} from "./checkout-request.ts";
import { encodeStripeForm } from "./stripe-form.ts";

const registry = {
  versions: [
    { document: "eula", version: "2.0" },
    { document: "eula", version: "2.1" },
    { document: "privacy", version: "1.8" },
    { document: "enterprise-terms", version: "1.1" },
    { document: "dpa", version: "1.0" },
  ],
};
const NOW = new Date("2026-12-21T12:00:00.000Z");

const enterpriseBody = (overrides = {}) => ({
  product: "enterprise",
  accepted: true,
  acceptance: {
    customer_legal_name: "Example Corp, Inc.",
    customer_business_address: "1 Main St, Springfield, US",
    accepted_by_name: "Pat Signer",
    accepted_by_email: "pat@example.com",
    ...overrides,
  },
});

describe("parseCheckoutRequest", () => {
  it("requires acceptance for Pro", () => {
    assert.equal(parseCheckoutRequest({ product: "pro" }).ok, false);
    assert.equal(
      parseCheckoutRequest({ product: "pro", accepted: false }).ok,
      false
    );
    assert.equal(
      parseCheckoutRequest({ product: "pro", accepted: true }).ok,
      true
    );
  });

  it("accepts a form-post checkbox", () => {
    assert.equal(
      parseCheckoutRequest({ product: "pro", accepted: "on" }).ok,
      true
    );
  });

  it("rejects unknown products and non-objects", () => {
    assert.equal(
      parseCheckoutRequest({ product: "team", accepted: true }).ok,
      false
    );
    assert.equal(parseCheckoutRequest(null).ok, false);
  });

  it("requires every Enterprise buyer field", () => {
    const result = parseCheckoutRequest(
      enterpriseBody({ customer_legal_name: "  " })
    );
    assert.equal(result.ok, false);
    assert.match(result.error, /customer_legal_name/);
  });

  it("rejects an invalid signer email and over-long values", () => {
    assert.equal(
      parseCheckoutRequest(enterpriseBody({ accepted_by_email: "nope" })).ok,
      false
    );
    assert.equal(
      parseCheckoutRequest(
        enterpriseBody({ customer_business_address: "x".repeat(501) })
      ).ok,
      false
    );
  });

  it("drops unknown acceptance keys so the browser cannot inject metadata", () => {
    const result = parseCheckoutRequest(
      enterpriseBody({ terms_accepted_at: "1999-01-01", extra: "x" })
    );
    assert.equal(result.ok, true);
    assert.deepEqual(Object.keys(result.request.buyerFields).sort(), [
      "accepted_by_email",
      "accepted_by_name",
      "customer_business_address",
      "customer_legal_name",
    ]);
  });
});

describe("buildCheckoutMetadata", () => {
  it("overwrites the timestamp, versions, and method with server values", () => {
    const { request } = parseCheckoutRequest(
      enterpriseBody({
        terms_accepted_at: "1999-01-01",
        terms_versions: "eula@0.1",
      })
    );
    const metadata = buildCheckoutMetadata(request, NOW, registry);
    assert.equal(metadata.terms_accepted_at, NOW.toISOString());
    assert.equal(
      metadata.terms_versions,
      "enterprise-terms@1.1; eula@2.1; privacy@1.8; dpa@1.0"
    );
    assert.equal(
      metadata.terms_acceptance_method,
      "checkbox+checkout:ctrlyoke.dev/enterprise/checkout"
    );
    assert.equal(metadata.product, "enterprise");
    assert.deepEqual(missingEnterpriseAcceptanceFields(metadata), []);
  });

  it("records only the EULA and Privacy versions for Pro", () => {
    const { request } = parseCheckoutRequest({
      product: "pro",
      accepted: true,
    });
    const metadata = buildCheckoutMetadata(request, NOW, registry);
    assert.equal(metadata.terms_versions, "eula@2.1; privacy@1.8");
    assert.equal(
      metadata.terms_acceptance_method,
      "checkbox+checkout:ctrlyoke.dev/pricing"
    );
  });
});

describe("buildCheckoutSessionParams", () => {
  it("builds a one-time payment for Pro", () => {
    const { request } = parseCheckoutRequest({
      product: "pro",
      accepted: true,
    });
    const params = buildCheckoutSessionParams(
      request,
      buildCheckoutMetadata(request, NOW, registry),
      "price_pro"
    );
    assert.equal(params.mode, "payment");
    assert.equal(params.subscription_data, undefined);
    assert.equal(params.customer_email, undefined);
    const form = new URLSearchParams(encodeStripeForm(params));
    assert.equal(form.get("managed_payments[enabled]"), "true");
    assert.equal(form.get("line_items[0][price]"), "price_pro");
    assert.equal(form.get("line_items[0][quantity]"), "1");
    assert.equal(form.get("metadata[product]"), "pro");
  });

  it("builds a subscription for Enterprise that carries the record on the subscription too", () => {
    const { request } = parseCheckoutRequest(enterpriseBody());
    const params = buildCheckoutSessionParams(
      request,
      buildCheckoutMetadata(request, NOW, registry),
      "price_ent"
    );
    assert.equal(params.mode, "subscription");
    const form = new URLSearchParams(encodeStripeForm(params));
    assert.equal(form.get("customer_email"), "pat@example.com");
    assert.equal(
      form.get("subscription_data[metadata][customer_legal_name]"),
      "Example Corp, Inc."
    );
    assert.equal(
      form.get("metadata[customer_legal_name]"),
      "Example Corp, Inc."
    );
    assert.equal(
      form.get("cancel_url"),
      "https://ctrlyoke.dev/enterprise/checkout/"
    );
  });
});

describe("missingEnterpriseAcceptanceFields", () => {
  it("lists blank and absent fields", () => {
    assert.ok(
      missingEnterpriseAcceptanceFields({ customer_legal_name: " " }).includes(
        "customer_legal_name"
      )
    );
    assert.equal(missingEnterpriseAcceptanceFields(null).length, 7);
  });
});
