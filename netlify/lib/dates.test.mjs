import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatLongDate, nextAnnualCharge } from "./dates.ts";

describe("nextAnnualCharge", () => {
  const next = (iso) => nextAnnualCharge(new Date(iso));

  it("is the same UTC day one year later", () => {
    assert.equal(next("2026-12-22T23:59:00Z"), "2027-12-22");
    assert.equal(next("2027-02-28T00:00:00Z"), "2028-02-28");
  });

  it("moves February 29 to February 28, as Stripe does", () => {
    assert.equal(next("2028-02-29T12:00:00Z"), "2029-02-28");
  });
});

describe("formatLongDate", () => {
  it("does not shift the day in any time zone", () => {
    assert.equal(formatLongDate("2027-01-01"), "January 1, 2027");
  });
});
