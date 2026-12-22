import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TAX_COVERED_COUNTRIES } from "../../src/license/StripeConstants.ts";
import {
  coverageChange,
  coverageChangeEmail,
  coverageCheckFailedEmail,
  isTaxCovered,
  parseCoveredCountries,
  radarRuleCondition,
  uncoveredOrderEmail,
} from "./tax-countries.ts";

/** Stripe's page, reduced to the parts around the country list. */
const page = (codes) => `# Tax compliance

### Domestic sales

- FR

### Cross-border sales 

Managed Payments handles indirect tax compliance in the following countries.

### Africa

${codes.map((code) => `- ${code}`).join("\n")}

> Managed Payments only supports cross-border sales to customers in Serbia for some sellers.

## Unsupported countries for tax coverage

- BR
`;

describe("TAX_COVERED_COUNTRIES", () => {
  it("is sorted, unique two-letter codes", () => {
    assert.deepEqual(
      [...new Set(TAX_COVERED_COUNTRIES)].sort(),
      TAX_COVERED_COUNTRIES
    );
    for (const code of TAX_COVERED_COUNTRIES) assert.match(code, /^[A-Z]{2}$/);
  });
});

describe("isTaxCovered", () => {
  it("accepts listed countries and refuses others and missing ones", () => {
    assert.equal(isTaxCovered("US"), true);
    assert.equal(isTaxCovered("DE"), true);
    assert.equal(isTaxCovered("BR"), false);
    assert.equal(isTaxCovered(""), false);
    assert.equal(isTaxCovered(null), false);
    assert.equal(isTaxCovered(undefined), false);
  });
});

describe("parseCoveredCountries", () => {
  it("reads only the cross-border section", () => {
    const codes = parseCoveredCountries(page(TAX_COVERED_COUNTRIES));
    assert.deepEqual(codes, TAX_COVERED_COUNTRIES);
    assert.ok(!codes.includes("BR"));
  });

  it("throws when the list is missing or implausibly short", () => {
    assert.throws(() => parseCoveredCountries("# Moved"), /layout/);
    assert.throws(() => parseCoveredCountries(page(["US", "CA"])), /only 2/);
  });
});

describe("coverageChange", () => {
  it("is null when the lists match in any order", () => {
    assert.equal(coverageChange(["US", "CA"], ["CA", "US"]), null);
  });

  it("names added and removed countries", () => {
    assert.deepEqual(coverageChange(["US", "BR"], ["US", "CA"]), {
      added: ["BR"],
      removed: ["CA"],
    });
  });
});

describe("coverageChangeEmail", () => {
  it("names the countries and includes the new rule text", () => {
    const { html } = coverageChangeEmail({ added: ["BR"], removed: ["CA"] }, [
      "BR",
      "US",
    ]);
    assert.match(html, /Now covered:<\/strong> Brazil \(BR\)/);
    assert.match(html, /No longer covered:<\/strong> Canada \(CA\)/);
    assert.match(html, /IN \(&#39;BR&#39;, &#39;US&#39;\)/);
    assert.match(html, /Enterprise customer/);
  });

  it("leaves out a side with no changes", () => {
    const { html } = coverageChangeEmail({ added: ["BR"], removed: [] }, [
      "BR",
    ]);
    assert.doesNotMatch(html, /No longer covered/);
    assert.doesNotMatch(html, /Enterprise customer/);
  });
});

describe("radarRuleCondition", () => {
  it("also blocks a missing country", () => {
    assert.equal(
      radarRuleCondition(["CA", "US"]),
      "is_missing(:billing_address_country:) OR NOT (:billing_address_country: IN ('CA', 'US'))"
    );
  });
});

describe("uncoveredOrderEmail", () => {
  const order = {
    sessionId: "cs_1",
    paymentIntentId: "pi_1",
    subscriptionId: null,
    payerEmail: "<b>@example.com",
    country: "BR",
    testMode: false,
  };

  it("names the country and escapes buyer text", () => {
    const { subject, html } = uncoveredOrderEmail(order);
    assert.equal(subject, "Refund needed: paid order from Brazil (BR)");
    assert.match(html, /&lt;b&gt;@example\.com/);
    assert.doesNotMatch(html, /Cancel the subscription/);
  });

  it("says to cancel a subscription, and marks test orders", () => {
    const { subject, html } = uncoveredOrderEmail({
      ...order,
      paymentIntentId: null,
      subscriptionId: "sub_1",
      testMode: true,
    });
    assert.match(subject, /^\[TEST\] /);
    assert.match(html, /sub_1/);
    assert.match(html, /Cancel the subscription/);
  });

  it("handles an order with no country", () => {
    const { subject } = uncoveredOrderEmail({ ...order, country: null });
    assert.equal(subject, "Refund needed: paid order from no country");
  });
});

describe("coverageCheckFailedEmail", () => {
  it("gives the reason, escaped", () => {
    assert.match(coverageCheckFailedEmail("a <b>").html, /a &lt;b&gt;/);
  });
});
