import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { buyerInformationHtml } from "./buyer-information.ts";
import { agreementTexts, agreementVersions } from "./checkout-agreement.ts";
import { purchaseConfirmation } from "./purchase-confirmation.ts";

const registry = JSON.parse(readFileSync("legal/versions.json", "utf8"));
const record = (product) => ({
  schemaVersion: 1,
  product,
  acceptedAt: "2026-12-22T15:04:00.000Z",
  versions: agreementVersions(registry, product),
  method: "test",
  agreement: agreementTexts(registry, product, "2027-12-22"),
  buyer: {},
});

describe("purchaseConfirmation", () => {
  it("confirms a Pro buyer's delivery request and includes the Buyer Information", async () => {
    const { html, attachments } = await purchaseConfirmation(
      true,
      record("pro"),
      registry.documents
    );
    assert.match(
      html,
      /On December 22, 2026 at 3:04\sPM UTC you asked us to send your key immediately and agreed that any statutory right to withdraw would end when it was sent\./
    );
    assert.ok(html.includes(buyerInformationHtml()));
    assert.equal(attachments.length, 0);
  });

  it("does not claim a request that was never recorded", async () => {
    const { html } = await purchaseConfirmation(true, null, registry.documents);
    assert.doesNotMatch(html, /you asked us to send your key/);
    assert.ok(html.includes(buyerInformationHtml()));
  });

  it("sends an Enterprise buyer the agreement and every accepted text", async () => {
    const { html, attachments } = await purchaseConfirmation(
      false,
      record("enterprise"),
      registry.documents
    );
    assert.match(html, /☑ I agree to automatic renewal\./);
    assert.match(html, /The next charge is on December 22, 2027\./);
    assert.deepEqual(
      attachments.map(({ filename }) => filename.replace(/[\d.]+\.txt$/, "")),
      ["ctrlyoke-enterprise-terms-", "ctrlyoke-eula-", "ctrlyoke-dpa-"]
    );
    assert.match(
      Buffer.from(attachments[0].content, "base64").toString(),
      /^# ctrlyoke Enterprise Subscription Terms/
    );
    for (const route of ["enterprise-terms", "terms", "dpa"]) {
      assert.match(
        html,
        new RegExp(`https://ctrlyoke\\.dev/${route}/[\\d.]+/"`)
      );
    }
  });
});

describe("buyerInformationHtml", () => {
  it("shows the phone number once there is one", () => {
    assert.match(
      buyerInformationHtml("+1 555 0100"),
      /Phone \+1 555 0100\. Sold/
    );
    assert.doesNotMatch(buyerInformationHtml(null), /Phone|null/);
  });
});
