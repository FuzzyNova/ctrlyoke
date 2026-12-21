import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  KEYGEN_ENTERPRISE_POLICY_ID,
  KEYGEN_PRO_POLICY_ID,
} from "../../src/license/KeygenConstants.ts";
import { isFullyRefunded, keygenPolicyForPrices } from "./stripe-routing.ts";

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
