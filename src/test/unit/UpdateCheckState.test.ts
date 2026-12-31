import * as assert from "assert";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { suite, test } from "mocha";
import {
  FileUpdateCheckStateStore,
  UPDATE_CHECK_INTERVAL_MS,
} from "../../utils/UpdateCheckState";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";

suite("UpdateCheckState", () => {
  test("merges fields and atomically claims one daily attempt across stores", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-update-state-")
    );
    try {
      const file = path.join(dir, "update-check.json");
      const a = new FileUpdateCheckStateStore(file);
      const b = new FileUpdateCheckStateStore(file);
      const results = await Promise.all([
        a.claimAutomaticAttempt(100),
        b.claimAutomaticAttempt(100),
      ]);
      assert.strictEqual(results.filter(Boolean).length, 1);
      await a.update({ consent: { answeredAt: 101, wordingVersion: 1 } });
      await b.update({
        lastSuccessfulCheck: {
          checkedAt: 102,
          version: "1.2.0",
          nodeEngine: ">=22",
        },
      });
      assert.deepStrictEqual(await a.read(), {
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.UPDATE_CHECK],
        lastAutomaticAttemptAt: 100,
        consent: { answeredAt: 101, wordingVersion: 1 },
        lastSuccessfulCheck: {
          checkedAt: 102,
          version: "1.2.0",
          nodeEngine: ">=22",
        },
      });
      assert.strictEqual(
        await a.claimAutomaticAttempt(100 + UPDATE_CHECK_INTERVAL_MS - 1),
        false
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("a stored time in the future does not block checks", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-update-state-")
    );
    try {
      const store = new FileUpdateCheckStateStore(
        path.join(dir, "update-check.json")
      );
      await store.update({
        lastAutomaticAttemptAt: 10 * UPDATE_CHECK_INTERVAL_MS,
        lastSuccessfulCheck: {
          checkedAt: 10 * UPDATE_CHECK_INTERVAL_MS,
          version: "1.2.0",
          nodeEngine: ">=22",
        },
      });
      assert.strictEqual(
        await store.claimAutomaticAttempt(UPDATE_CHECK_INTERVAL_MS),
        true
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("treats corrupt data as empty and preserves a newer format byte-for-byte", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-update-state-")
    );
    try {
      const file = path.join(dir, "update-check.json");
      await fs.writeFile(file, "corrupt");
      assert.strictEqual(
        (await new FileUpdateCheckStateStore(file).read()).schemaVersion,
        1
      );
      const newer = '{ "schemaVersion": 99, "future": true }';
      await fs.writeFile(file, newer);
      const store = new FileUpdateCheckStateStore(file);
      await store.update({ lastAutomaticAttemptAt: 7 });
      assert.strictEqual(await fs.readFile(file, "utf8"), newer);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
