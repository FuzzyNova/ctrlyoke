import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shownAgreement } from "./checkout-agreement.ts";
import {
  buildAcceptanceRecord,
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

const parse = (body) => parseCheckoutRequest(body, registry);
const proBody = (overrides = {}) => ({
  product: "pro",
  accepted: ["terms"],
  shown: shownAgreement(registry, "pro"),
  ...overrides,
});
const enterpriseBody = (fields = {}) => ({
  product: "enterprise",
  accepted: ["terms"],
  shown: shownAgreement(registry, "enterprise"),
  acceptance: {
    customer_legal_name: "Example Corp, Inc.",
    customer_business_address: "1 Main St, Springfield, US",
    accepted_by_name: "Pat Signer",
    accepted_by_email: "pat@example.com",
    ...fields,
  },
});

describe("parseCheckoutRequest", () => {
  it("requires every statement to be ticked", () => {
    assert.equal(parse(proBody()).ok, true);
    for (const accepted of [undefined, [], true, ["other"]]) {
      assert.equal(parse(proBody({ accepted })).ok, false);
    }
  });

  it("accepts a single form-post checkbox", () => {
    assert.equal(parse(proBody({ accepted: "terms" })).ok, true);
  });

  it("rejects a page that showed an older agreement", () => {
    const older = {
      versions: registry.versions.filter((v) => v.version !== "2.1"),
    };
    const result = parse(proBody({ shown: shownAgreement(older, "pro") }));
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.equal(parse(proBody({ shown: undefined })).status, 409);
  });

  it("rejects unknown products and non-objects", () => {
    assert.equal(parse(proBody({ product: "team" })).ok, false);
    assert.equal(parse(null).ok, false);
  });

  it("requires every Enterprise buyer field", () => {
    const result = parse(enterpriseBody({ customer_legal_name: "  " }));
    assert.equal(result.ok, false);
    assert.match(result.error, /customer_legal_name/);
  });

  it("rejects an invalid signer email and over-long values", () => {
    assert.equal(
      parse(enterpriseBody({ accepted_by_email: "nope" })).ok,
      false
    );
    assert.equal(
      parse(enterpriseBody({ customer_business_address: "x".repeat(501) })).ok,
      false
    );
  });

  it("drops fields the browser should not set", () => {
    const result = parse(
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

describe("buildAcceptanceRecord", () => {
  it("records the server's time, versions, and exact wording for Enterprise", () => {
    const record = buildAcceptanceRecord(
      parse(enterpriseBody()).request,
      NOW,
      registry
    );
    assert.equal(record.acceptedAt, NOW.toISOString());
    assert.equal(
      record.versions,
      "enterprise-terms@1.1; eula@2.1; privacy@1.8; dpa@1.0"
    );
    assert.equal(
      record.method,
      "checkbox+checkout:ctrlyoke.dev/enterprise/checkout"
    );
    assert.equal(record.statements.length, 1);
    assert.match(
      record.statements[0],
      /the Enterprise Terms 1\.1, the ctrlyoke/
    );
    assert.equal(record.buyer.customer_legal_name, "Example Corp, Inc.");
  });

  it("records only the EULA and Privacy versions for Pro", () => {
    const record = buildAcceptanceRecord(
      parse(proBody()).request,
      NOW,
      registry
    );
    assert.equal(record.versions, "eula@2.1; privacy@1.8");
    assert.deepEqual(record.statements, [
      "I accept the ctrlyoke Commercial License (EULA) 2.1 and acknowledge the Privacy Policy 1.8.",
    ]);
    assert.deepEqual(record.buyer, {});
  });
});

describe("buildCheckoutSessionParams", () => {
  it("builds a one-time payment for Pro", () => {
    const form = new URLSearchParams(
      encodeStripeForm(buildCheckoutSessionParams("pro", "price_pro"))
    );
    assert.equal(form.get("mode"), "payment");
    assert.equal(form.get("managed_payments[enabled]"), "true");
    assert.equal(form.get("line_items[0][price]"), "price_pro");
    assert.equal(form.get("line_items[0][quantity]"), "1");
  });

  it("builds a subscription for Enterprise", () => {
    const params = buildCheckoutSessionParams("enterprise", "price_ent");
    assert.equal(params.mode, "subscription");
    assert.equal(
      params.cancel_url,
      "https://ctrlyoke.dev/enterprise/checkout/"
    );
  });

  it("sends Stripe no buyer data or metadata", () => {
    for (const product of ["pro", "enterprise"]) {
      assert.deepEqual(
        Object.keys(buildCheckoutSessionParams(product, "price")).sort(),
        ["cancel_url", "line_items", "managed_payments", "mode", "success_url"]
      );
    }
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
