import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renewalDateWithin } from "./renewal-date.ts";

const now = Date.parse("2027-12-01T15:00:00Z");
const within = (recorded, expiry) =>
  renewalDateWithin(recorded, expiry, now, 32);

describe("renewalDateWithin", () => {
  it("uses the recorded charge date while it is ahead", () => {
    assert.equal(
      within("2027-12-31T23:00:00Z", "2028-01-01T01:00:00Z"),
      "2027-12-31"
    );
  });

  it("uses the license expiry when the recorded date was never updated", () => {
    assert.equal(
      within("2026-12-31T00:00:00Z", "2027-12-31T00:00:00Z"),
      "2027-12-31"
    );
    assert.equal(within(undefined, "2027-12-31T00:00:00Z"), "2027-12-31");
  });

  it("returns null outside the window or with no future date", () => {
    assert.equal(within("2028-02-01T00:00:00Z", "2027-12-31T00:00:00Z"), null);
    assert.equal(within("2026-12-31T00:00:00Z", "2027-11-30T00:00:00Z"), null);
    assert.equal(within(undefined, null), null);
  });
});
