import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatUtcDateTime } from "./dates.ts";
import { parseRefundRequest, refundDueDate } from "./refund-request.ts";

const fields = (overrides = {}) => ({
  name: "Pat Buyer",
  email: "pat@example.com",
  product: "pro",
  order: "",
  ...overrides,
});

describe("parseRefundRequest", () => {
  it("accepts a request without an order number", () => {
    assert.deepEqual(parseRefundRequest(fields({ name: " Pat Buyer " })), {
      kind: "valid",
      request: {
        name: "Pat Buyer",
        email: "pat@example.com",
        product: "pro",
        order: "",
      },
    });
  });

  it("rejects missing or malformed fields", () => {
    for (const bad of [
      { name: " " },
      { email: "nope" },
      { product: "team" },
      { order: "x".repeat(201) },
    ]) {
      assert.equal(parseRefundRequest(fields(bad)).kind, "invalid");
    }
  });

  it("rejects links, which would be emailed to the address typed in", () => {
    for (const bad of [
      { name: "Win at https://spam.example" },
      { order: "WWW.spam.example" },
    ]) {
      assert.equal(parseRefundRequest(fields(bad)).kind, "invalid");
    }
  });

  it("flags a filled trap field", () => {
    assert.equal(parseRefundRequest(fields({ website: "x" })).kind, "trapped");
  });
});

describe("refund dates", () => {
  const receivedAt = new Date("2026-12-21T15:04:00Z");
  it("gives 14 days to pay", () => {
    assert.equal(refundDueDate(receivedAt), "2027-01-04");
  });
  it("shows the date and time in UTC", () => {
    assert.match(
      formatUtcDateTime(receivedAt),
      /^December 21, 2026 at 3:04\sPM UTC$/
    );
  });
});
