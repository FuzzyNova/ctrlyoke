import * as assert from "assert";
import { suite, test } from "mocha";
import { evaluateUpdateCheck } from "../../utils/UpdateCheckEvaluation";
import { UPDATE_CHECK_STATUSES } from "../../types/UpdateCheckTypes";

suite("UpdateCheckEvaluation", () => {
  const versions = {
    runningVersion: "1.2.0",
    installedVersion: "1.2.0",
    runningNodeVersion: "22.12.0",
  };
  const release = (version: string, nodeEngine = ">=22.12.0") => ({
    lastSuccessfulCheck: { checkedAt: 1, version, nodeEngine },
  });

  test("classifies newer, equal and older releases", () => {
    assert.strictEqual(
      evaluateUpdateCheck(versions, release("1.3.0")).status,
      UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE
    );
    assert.strictEqual(
      evaluateUpdateCheck(versions, release("1.2.0")).status,
      UPDATE_CHECK_STATUSES.UP_TO_DATE
    );
    assert.strictEqual(
      evaluateUpdateCheck(versions, release("1.1.9")).status,
      UPDATE_CHECK_STATUSES.UP_TO_DATE
    );
  });

  test("reports unsupported or unparseable Node ranges", () => {
    assert.deepStrictEqual(
      evaluateUpdateCheck(versions, release("1.3.0", ">=24")),
      {
        status: UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED,
        latestVersion: "1.3.0",
        requiredNodeRange: ">=24",
      }
    );
    assert.strictEqual(
      evaluateUpdateCheck(versions, release("1.3.0", "latest-node")).status,
      UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED
    );
  });

  test("installed but not running takes priority over a registry update", () => {
    assert.deepStrictEqual(
      evaluateUpdateCheck(
        { ...versions, installedVersion: "1.4.0" },
        release("1.5.0")
      ),
      {
        status: UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING,
        installedVersion: "1.4.0",
        runningVersion: "1.2.0",
      }
    );
  });

  test("reports not checked without a successful result", () => {
    assert.strictEqual(
      evaluateUpdateCheck(versions, {}).status,
      UPDATE_CHECK_STATUSES.NOT_CHECKED
    );
  });
});
