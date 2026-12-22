import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatPrice,
  isLateReminder,
  renewalReminderEmail,
  termsChangedSince,
} from "./renewal-reminder.ts";

const reminder = (overrides = {}) =>
  renewalReminderEmail({
    buyerName: "Pat <b>",
    renewalDate: "2027-12-22",
    price: "US$4,499",
    changes: [],
    late: false,
    ...overrides,
  });

describe("renewalReminderEmail", () => {
  it("states the date, term, price, and how to cancel or get a refund", () => {
    const { subject, html } = reminder();
    assert.match(subject, /renews on December 22, 2027$/);
    for (const text of [
      "renews automatically on <strong>December 22, 2027</strong> for one more year",
      "<strong>US$4,499</strong> plus any applicable tax",
      "https://link.com",
      "billing@ctrlyoke.dev within 30 days after the charge.",
      "Pat &lt;b&gt;",
    ]) {
      assert.ok(html.includes(text), text);
    }
    assert.doesNotMatch(html, /48 hours|late|Updated terms/);
  });

  it("extends the refund period when it goes out late", () => {
    const { html } = reminder({ late: true });
    assert.match(html, /This reminder is late/);
    assert.match(html, /the charge or this email, whichever is later/);
  });

  it("describes and links each updated document", () => {
    const { html } = reminder({
      changes: [
        {
          title: "ctrlyoke Commercial License",
          version: "2.7",
          url: "https://ctrlyoke.dev/terms/2.7/",
          summary: "Adds a thing.",
        },
      ],
    });
    assert.match(
      html,
      /terms\/2\.7\/">ctrlyoke Commercial License 2\.7<\/a>: Adds a thing\./
    );
    assert.match(html, /cancel before the renewal date, or get a full refund/);
  });
});

describe("isLateReminder", () => {
  it("is late with less than 30 days left", () => {
    assert.equal(
      isLateReminder("2027-12-31", Date.parse("2027-12-01T00:00:00Z")),
      false
    );
    assert.equal(
      isLateReminder("2027-12-31", Date.parse("2027-12-01T15:00:00Z")),
      true
    );
  });
});

describe("termsChangedSince", () => {
  it("starts at the purchase in the first term, then at last year's reminder", () => {
    assert.equal(
      termsChangedSince("2027-12-22", "2026-12-22T15:00:00Z"),
      "2026-12-22"
    );
    assert.equal(
      termsChangedSince("2028-12-22", "2026-12-22T15:00:00Z"),
      "2027-11-12"
    );
  });
});

describe("formatPrice", () => {
  it("formats Stripe's minor units", () => {
    assert.equal(formatPrice(449900, "usd"), "US$4,499");
    assert.equal(formatPrice(449950, "usd"), "US$4,499.50");
    assert.match(formatPrice(500000, "jpy"), /^JPY\s500,000$/);
  });
});
