import * as assert from "assert";
import * as fs from "fs";
import { suite, setup, teardown, test } from "mocha";
import { AntigravityStepDatabase } from "../../core/harness/antigravity/AntigravityStepDatabase";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { useFakeUserHome } from "../helpers/fakeUserHome";
import { writeAntigravityStepDatabase } from "../helpers/antigravityStepDatabase";

const CONVERSATION_ID = "12345678-1234-4234-8234-123456789abc";

suite("AntigravityStepDatabase", () => {
  let home: string;
  let restoreHome: () => void;
  const database = new AntigravityStepDatabase();

  setup(() => {
    home = makeTempDir("ctrlyoke-agy-steps-");
    restoreHome = useFakeUserHome(home);
  });

  teardown(() => {
    restoreHome();
    removeTempDir(home);
  });

  test("reads one step's payload by step index", () => {
    writeAntigravityStepDatabase(home, CONVERSATION_ID, [
      { idx: 2, payload: Uint8Array.from([1, 2, 3]) },
      { idx: 3, payload: Uint8Array.from([4, 5]) },
    ]);
    assert.deepStrictEqual(
      Array.from(database.readStepPayload(CONVERSATION_ID, 3) ?? []),
      [4, 5]
    );
  });

  test("returns undefined for a missing database or row", () => {
    assert.strictEqual(database.readStepPayload(CONVERSATION_ID, 2), undefined);
    writeAntigravityStepDatabase(home, CONVERSATION_ID, [
      { idx: 2, payload: Uint8Array.from([1]) },
    ]);
    assert.strictEqual(database.readStepPayload(CONVERSATION_ID, 7), undefined);
  });

  test("returns undefined for a file that is not a database", () => {
    const dbPath = writeAntigravityStepDatabase(home, CONVERSATION_ID, []);
    fs.rmSync(`${dbPath}-wal`, { force: true });
    fs.rmSync(`${dbPath}-shm`, { force: true });
    fs.writeFileSync(dbPath, "not a database");
    assert.strictEqual(database.readStepPayload(CONVERSATION_ID, 2), undefined);
  });

  test("never turns a malformed conversation ID into a path", () => {
    assert.strictEqual(
      AntigravityStepDatabase.databasePath("../../etc/passwd"),
      undefined
    );
    assert.strictEqual(
      database.readStepPayload("../../etc/passwd", 2),
      undefined
    );
  });
});
