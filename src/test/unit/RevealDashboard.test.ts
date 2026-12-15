import * as assert from "assert";
import { suite, test } from "mocha";
import {
  REVEAL_DASHBOARD_ENV,
  shouldRevealDashboard,
} from "../../dev/RevealDashboard";

suite("RevealDashboard", () => {
  test("reveals the panel when the media host asks for it", () => {
    assert.strictEqual(
      shouldRevealDashboard({ [REVEAL_DASHBOARD_ENV]: "1" }),
      true
    );
  });

  test("leaves the panel alone otherwise", () => {
    assert.strictEqual(shouldRevealDashboard({}), false);
    assert.strictEqual(
      shouldRevealDashboard({ [REVEAL_DASHBOARD_ENV]: "0" }),
      false
    );
  });
});
