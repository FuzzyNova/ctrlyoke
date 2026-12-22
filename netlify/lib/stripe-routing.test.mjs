import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  KEYGEN_ENTERPRISE_POLICY_ID,
  KEYGEN_PRO_POLICY_ID,
} from "../../src/license/KeygenConstants.ts";
import {
  classifyRefundedInvoice,
  isFullyRefunded,
  keygenPolicyForPrices,
} from "./stripe-routing.ts";

const table = {
  live: { pro: "price_live_pro", enterprise: null },
  sandbox: { pro: "price_sb_pro", enterprise: "price_sb_ent" },
};

describe("keygenPolicyForPrices", () => {
  it("routes live and sandbox price ids to the policy", () => {
    assert.equal(
      keygenPolicyForPrices(["price_live_pro"], table),
      KEYGEN_PRO_POLICY_ID
    );
    assert.equal(
      keygenPolicyForPrices(["price_sb_ent"], table),
      KEYGEN_ENTERPRISE_POLICY_ID
    );
  });

  it("returns null for an unknown price and never matches an unset live id", () => {
    assert.equal(keygenPolicyForPrices(["price_other"], table), null);
    assert.equal(keygenPolicyForPrices([], table), null);
  });

  it("uses the first recognized price", () => {
    assert.equal(
      keygenPolicyForPrices(["price_other", "price_sb_pro"], table),
      KEYGEN_PRO_POLICY_ID
    );
  });
});

describe("isFullyRefunded", () => {
  it("is true only for a full refund", () => {
    assert.equal(isFullyRefunded({ refunded: true }), true);
    assert.equal(isFullyRefunded({ refunded: false }), false);
    assert.equal(isFullyRefunded({}), false);
  });
});

describe("classifyRefundedInvoice", () => {
  const first = {
    id: "in_1",
    billing_reason: "subscription_create",
    created: 100,
  };
  const second = {
    id: "in_2",
    billing_reason: "subscription_cycle",
    created: 200,
  };
  const third = {
    id: "in_3",
    billing_reason: "subscription_cycle",
    created: 300,
  };

  it("ends the license when the refund paid for the current term", () => {
    assert.equal(classifyRefundedInvoice(first, null), "current");
    assert.equal(classifyRefundedInvoice(second, second), "current");
  });

  it("keeps the license when the refund paid for an earlier term", () => {
    assert.equal(classifyRefundedInvoice(first, second), "not-current");
    assert.equal(classifyRefundedInvoice(second, third), "not-current");
  });

  it("waits when the refunded renewal has not been applied yet", () => {
    assert.equal(classifyRefundedInvoice(second, null), "not-applied-yet");
    assert.equal(classifyRefundedInvoice(third, second), "not-applied-yet");
  });

  it("never ends the license for another kind of invoice", () => {
    const manual = { id: "in_9", billing_reason: "manual", created: 400 };
    assert.equal(classifyRefundedInvoice(manual, null), "not-current");
    assert.equal(classifyRefundedInvoice(manual, second), "not-current");
  });
});
