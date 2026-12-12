import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import {
  EarliestTrialStateStore,
  FileTrialStateStore,
} from "../../license/MachineTrialState";
import {
  LicenseService,
  type LicenseTrialStateStore,
} from "../../license/LicenseService";
import {
  REMOTE_ACCESS_TRIAL_MS,
  REMOTE_ACCESS_TRIAL_START_KEY,
  remoteAccessTrialDaysLeft,
} from "../../license/RemoteAccessTrial";
import { MemorySecretStore } from "../../platform/SecretStore";
import { isNewerSchemaError } from "../../utils/PersistedSchemaGuard";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const KEY = REMOTE_ACCESS_TRIAL_START_KEY;
const NOW = Date.parse("2026-12-12T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

class MapTrialState implements LicenseTrialStateStore {
  readonly values = new Map<string, unknown>();
  failReads = false;
  failWrites = false;

  get<T>(key: string): T | undefined {
    if (this.failReads) throw new Error("read failed");
    return this.values.get(key) as T | undefined;
  }

  async update(key: string, value: unknown): Promise<void> {
    if (this.failWrites) throw new Error("write failed");
    this.values.set(key, value);
  }
}

suite("MachineTrialState", () => {
  let dir: string;
  let filePath: string;

  setup(() => {
    dir = makeTempDir("ctrlyoke-trial-");
    filePath = path.join(dir, "license", "trial.json");
  });

  teardown(() => removeTempDir(dir));

  suite("FileTrialStateStore", () => {
    test("reads a missing file as no trial and writes a versioned record", async () => {
      const store = new FileTrialStateStore(filePath);
      assert.strictEqual(store.get(KEY), undefined);

      await store.update(KEY, NOW);

      assert.deepStrictEqual(JSON.parse(fs.readFileSync(filePath, "utf8")), {
        schemaVersion: 1,
        values: { [KEY]: NOW },
      });
      assert.strictEqual(store.get(KEY), NOW);
    });

    test("sees a trial another process started", async () => {
      const reader = new FileTrialStateStore(filePath);
      assert.strictEqual(reader.get(KEY), undefined);

      await new FileTrialStateStore(filePath).update(KEY, NOW);

      assert.strictEqual(reader.get(KEY), NOW);
    });

    test("throws on a malformed file so the trial fails closed", () => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, "{ not json");
      assert.throws(() => new FileTrialStateStore(filePath).get(KEY));
    });

    test("reads but refuses to write a record from a newer ctrlyoke", async () => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const newer = { schemaVersion: 99, values: { [KEY]: NOW } };
      fs.writeFileSync(filePath, JSON.stringify(newer));
      const store = new FileTrialStateStore(filePath);

      assert.strictEqual(store.get(KEY), NOW);
      await assert.rejects(store.update(KEY, NOW + 1), isNewerSchemaError);
      assert.deepStrictEqual(
        JSON.parse(fs.readFileSync(filePath, "utf8")),
        newer
      );
    });
  });

  suite("EarliestTrialStateStore", () => {
    test("reads the earliest start time and writes every store", async () => {
      const first = new MapTrialState();
      const second = new MapTrialState();
      first.values.set(KEY, NOW);
      second.values.set(KEY, NOW - DAY);
      const store = new EarliestTrialStateStore([first, second]);

      assert.strictEqual(store.get(KEY), NOW - DAY);

      await store.update(KEY, 5);
      assert.strictEqual(first.values.get(KEY), 5);
      assert.strictEqual(second.values.get(KEY), 5);
    });

    test("skips an unreadable store while another can be read", () => {
      const broken = new MapTrialState();
      broken.failReads = true;
      const working = new MapTrialState();
      working.values.set(KEY, NOW);

      assert.strictEqual(
        new EarliestTrialStateStore([broken, working]).get(KEY),
        NOW
      );
    });

    test("throws when no store can be read", () => {
      const broken = new MapTrialState();
      broken.failReads = true;
      assert.throws(() => new EarliestTrialStateStore([broken]).get(KEY));
    });

    test("succeeds when one store takes the write and fails when none does", async () => {
      const broken = new MapTrialState();
      broken.failWrites = true;
      const working = new MapTrialState();

      await new EarliestTrialStateStore([broken, working]).update(KEY, NOW);
      assert.strictEqual(working.values.get(KEY), NOW);

      const alsoBroken = new MapTrialState();
      alsoBroken.failWrites = true;
      await assert.rejects(
        new EarliestTrialStateStore([broken, alsoBroken]).update(KEY, NOW)
      );
    });
  });

  test("gives a Node host one trial, recorded in the machine file", async () => {
    const service = new LicenseService(new MemorySecretStore(), {
      now: () => NOW,
      trialState: new FileTrialStateStore(filePath),
    });
    try {
      assert.strictEqual(await service.canUseRemoteAccess(), true);
      assert.strictEqual(fs.existsSync(filePath), false);

      assert.strictEqual(await service.beginRemoteAccess(), true);
      assert.strictEqual(
        new FileTrialStateStore(filePath).get(KEY),
        NOW,
        "the first remote request records the trial start"
      );
      assert.strictEqual(
        await service.getRemoteAccessTrialEndsAt(),
        NOW + REMOTE_ACCESS_TRIAL_MS
      );
    } finally {
      service.dispose();
    }
  });

  test("shares the extension's earlier trial with the CLI's file", async () => {
    const globalState = new MapTrialState();
    globalState.values.set(KEY, NOW - REMOTE_ACCESS_TRIAL_MS);
    const service = new LicenseService(new MemorySecretStore(), {
      now: () => NOW,
      trialState: new EarliestTrialStateStore([
        new FileTrialStateStore(filePath),
        globalState,
      ]),
    });
    try {
      assert.strictEqual(await service.canUseRemoteAccess(), false);
      assert.strictEqual(await service.beginRemoteAccess(), false);
    } finally {
      service.dispose();
    }
  });

  test("counts trial days left rounded up, and none once it has ended", () => {
    assert.strictEqual(remoteAccessTrialDaysLeft(null, NOW), null);
    assert.strictEqual(remoteAccessTrialDaysLeft(NOW, NOW), null);
    assert.strictEqual(remoteAccessTrialDaysLeft(NOW + 1, NOW), 1);
    assert.strictEqual(remoteAccessTrialDaysLeft(NOW + DAY + 1, NOW), 2);
  });
});
