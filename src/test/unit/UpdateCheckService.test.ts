import * as assert from "assert";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { suite, test } from "mocha";
import {
  UpdateCheckService,
  type UpdateCheckTimer,
} from "../../utils/UpdateCheckService";
import {
  FileUpdateCheckStateStore,
  type UpdateCheckState,
  type UpdateCheckStateStore,
} from "../../utils/UpdateCheckState";

class FakeTimers {
  private nextId = 0;
  readonly callbacks = new Map<
    number,
    { callback: () => void; delay: number }
  >();
  setTimeout(callback: () => void, delay: number): UpdateCheckTimer {
    const id = ++this.nextId;
    this.callbacks.set(id, { callback, delay });
    return id as unknown as UpdateCheckTimer;
  }
  clearTimeout(timer: UpdateCheckTimer): void {
    this.callbacks.delete(timer as unknown as number);
  }
  async fireNext(): Promise<void> {
    const [id, item] = [...this.callbacks.entries()][0] ?? [];
    if (!item) return;
    this.callbacks.delete(id!);
    item.callback();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }
}

class MemoryState implements UpdateCheckStateStore {
  value: UpdateCheckState = { schemaVersion: 1 };
  async read(): Promise<UpdateCheckState> {
    return this.value;
  }
  async update(
    patch: Partial<Omit<UpdateCheckState, "schemaVersion">>
  ): Promise<UpdateCheckState> {
    this.value = { ...this.value, ...patch };
    return this.value;
  }
  async claimAutomaticAttempt(now: number): Promise<boolean> {
    if (
      (this.value.lastAutomaticAttemptAt !== undefined &&
        now - this.value.lastAutomaticAttemptAt < 86_400_000) ||
      (this.value.lastSuccessfulCheck !== undefined &&
        now - this.value.lastSuccessfulCheck.checkedAt < 86_400_000)
    )
      return false;
    this.value = { ...this.value, lastAutomaticAttemptAt: now };
    return true;
  }
}

suite("UpdateCheckService", () => {
  const versions = () => ({
    runningVersion: "1.0.0",
    installedVersion: "1.0.0",
    runningNodeVersion: "22.12.0",
  });
  const make = (
    opts: {
      clock?: () => number;
      enabled?: () => boolean;
      dev?: boolean;
      state?: UpdateCheckStateStore;
      fetch?: (
        signal?: AbortSignal
      ) => Promise<{ version: string; nodeEngine: string }>;
    } = {}
  ) => {
    const timers = new FakeTimers();
    const state = opts.state ?? new MemoryState();
    let calls = 0;
    const service = new UpdateCheckService({
      clock: opts.clock ?? (() => 100),
      timers,
      stateStore: state,
      isAutomaticEnabled: opts.enabled ?? (() => false),
      isDevBuild: opts.dev ?? false,
      versions,
      client: {
        fetchLatest: async (signal) => {
          calls++;
          return opts.fetch
            ? opts.fetch(signal)
            : { version: "1.1.0", nodeEngine: ">=22.12.0" };
        },
      },
      log: { warn: () => undefined },
    });
    return { service, timers, state, calls: () => calls };
  };

  test("automatic checks stay off, manual check works while off, and in-flight requests are joined", async () => {
    const pending: Array<
      (release: { version: string; nodeEngine: string }) => void
    > = [];
    const { service, timers, calls } = make({
      fetch: () => new Promise((resolve) => pending.push(resolve)),
    });
    service.start();
    await timers.fireNext();
    assert.strictEqual(calls(), 0);
    const first = service.checkManually();
    const second = service.checkManually();
    assert.strictEqual(calls(), 1);
    pending[0]!({ version: "1.1.0", nodeEngine: ">=22.12.0" });
    assert.deepStrictEqual(await first, await second);
    service.dispose();
  });

  test("skips dev builds, reuses stored results and checks after enabling later", async () => {
    let enabled = false;
    const stored = new MemoryState();
    stored.value.lastSuccessfulCheck = {
      checkedAt: 99,
      version: "1.2.0",
      nodeEngine: ">=22.12.0",
    };
    const dev = make({ enabled: () => true, dev: true });
    dev.service.start();
    await dev.timers.fireNext();
    assert.strictEqual(dev.calls(), 0);
    dev.service.dispose();

    const { service, timers, calls } = make({
      enabled: () => enabled,
      state: stored,
    });
    service.start();
    await timers.fireNext();
    assert.strictEqual(calls(), 0);
    enabled = true;
    service.automaticSettingChanged();
    await timers.fireNext();
    assert.strictEqual(calls(), 0);
    assert.strictEqual(service.getStatus().status, "update-available");
    service.dispose();
  });

  test("asks the store again within the day, so another server's old check doesn't delay the next one", async () => {
    let now = 86_400_000;
    const state = new MemoryState();
    state.value.lastSuccessfulCheck = {
      checkedAt: 60 * 60 * 1000,
      version: "1.0.0",
      nodeEngine: ">=22.12.0",
    };
    const { service, timers, calls } = make({
      enabled: () => true,
      state,
      clock: () => now,
    });
    service.start();
    await timers.fireNext();
    assert.strictEqual(calls(), 0);
    const [next] = [...timers.callbacks.values()];
    now += next!.delay;
    assert.ok(next!.delay <= 60 * 60 * 1000);
    await timers.fireNext();
    assert.strictEqual(calls(), 1);
    service.dispose();
  });

  test("a manual check reports its result when the store can't be written", async () => {
    const state = new MemoryState();
    state.update = async () => state.value;
    const { service } = make({ state });
    assert.strictEqual(
      (await service.checkManually()).status,
      "update-available"
    );
    service.dispose();
  });

  test("notifies on result change and dispose cancels timer and aborts request", async () => {
    let requestSignal: AbortSignal | undefined;
    const { service, timers } = make({
      fetch: (signal) => {
        requestSignal = signal;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true }
          );
        });
      },
    });
    const changes: string[] = [];
    service.subscribe(({ evaluation, checking }) =>
      changes.push(`${evaluation.status}:${checking}`)
    );
    service.start();
    assert.strictEqual(timers.callbacks.size, 1);
    const request = service.checkManually();
    await Promise.resolve();
    service.dispose();
    assert.strictEqual(timers.callbacks.size, 0);
    assert.strictEqual(requestSignal?.aborted, true);
    await assert.rejects(request, /aborted/);
    assert.deepStrictEqual(changes, ["not-checked:false", "not-checked:true"]);
  });

  test("two services sharing one state store make a single automatic request", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-update-service-")
    );
    try {
      let requests = 0;
      const file = path.join(dir, "update-check.json");
      const stateA = new FileUpdateCheckStateStore(file);
      const stateB = new FileUpdateCheckStateStore(file);
      const opts = {
        enabled: () => true,
        fetch: async () => {
          requests++;
          return { version: "1.1.0", nodeEngine: ">=22.12.0" };
        },
      };
      const a = make({ ...opts, state: stateA });
      const b = make({ ...opts, state: stateB });
      a.service.start();
      b.service.start();
      await Promise.all([a.timers.fireNext(), b.timers.fireNext()]);
      for (let attempt = 0; attempt < 20 && requests === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.strictEqual(requests, 1);
      for (
        let attempt = 0;
        attempt < 100 &&
        (a.service.getStatus().status !== "update-available" ||
          b.service.getStatus().status !== "update-available");
        attempt++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.strictEqual(a.service.getStatus().status, "update-available");
      assert.strictEqual(b.service.getStatus().status, "update-available");
      a.service.dispose();
      b.service.dispose();
    } finally {
      await fs.rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });
});
