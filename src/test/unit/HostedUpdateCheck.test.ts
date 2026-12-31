import * as assert from "assert";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { setup, suite, teardown, test } from "mocha";
import { configService } from "../../config/CtrlYokeConfigService";
import {
  createUserConfigBackend,
  FileConfigBackend,
} from "../../config/FileConfigBackend";
import {
  HostedUpdateCheck,
  type HostedUpdateCheckOptions,
} from "../../platform/HostedUpdateCheck";
import {
  MESSAGE_TYPES,
  SETTING_PATHS,
  SETTING_SCOPES,
} from "../../types/DashboardConstants";
import {
  UPDATE_AUTOMATIC_SETTINGS,
  UPDATE_CHECK_ACTIONS,
  UPDATE_CHECK_STATUSES,
} from "../../types/UpdateCheckTypes";
import type { UpdateCheckStatusMessage } from "../../types/WebviewMessageTypes";
import { DashboardMessageRouter } from "../../ui/DashboardMessageRouter";
import {
  FileUpdateCheckStateStore,
  UPDATE_CHECK_CONSENT_WORDING_VERSION,
  UPDATE_CHECK_INTERVAL_MS,
} from "../../utils/UpdateCheckState";
import { FakeUpdateCheckTimers } from "../helpers/fakeUpdateCheckTimers";

const SETTING = SETTING_PATHS.UPDATES_CHECK_AUTOMATICALLY;

suite("HostedUpdateCheck", () => {
  let root: string;
  let userFile: string;
  let workspaceFile: string;
  let store: FileUpdateCheckStateStore;
  let timers: FakeUpdateCheckTimers;
  let now: number;
  let requests: number;
  let failure: Error | undefined;
  let posted: UpdateCheckStatusMessage[];
  let checks: HostedUpdateCheck[];

  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-hosted-update-"));
    userFile = path.join(root, "user", "settings.json");
    workspaceFile = path.join(root, "workspace", "settings.json");
    await fs.mkdir(path.dirname(userFile));
    await fs.mkdir(path.dirname(workspaceFile));
    configService.setUserBackend(new FileConfigBackend(userFile));
    configService.setWorkspaceBackend(
      new FileConfigBackend(workspaceFile, path.dirname(workspaceFile))
    );
    store = new FileUpdateCheckStateStore(path.join(root, "update-check.json"));
    timers = new FakeUpdateCheckTimers();
    now = 10 * UPDATE_CHECK_INTERVAL_MS;
    requests = 0;
    failure = undefined;
    posted = [];
    checks = [];
    await installVersion("1.0.0");
  });

  teardown(async () => {
    for (const check of checks) check.dispose();
    configService.setUserBackend(createUserConfigBackend());
    configService.setWorkspaceBackend({
      getAll: () => ({}),
      set: async () => ({}),
    });
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  });

  function installVersion(version: string): Promise<void> {
    return fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ version })
    );
  }

  function create(
    overrides: Partial<HostedUpdateCheckOptions> = {}
  ): HostedUpdateCheck {
    const check = new HostedUpdateCheck({
      packageRoot: root,
      isDevBuild: false,
      runningVersion: "1.0.0",
      postMessage: (message) => posted.push(message),
      client: {
        fetchLatest: async () => {
          requests++;
          if (failure) throw failure;
          return { version: "1.1.0", nodeEngine: ">=22.12.0" };
        },
      },
      stateStore: store,
      clock: () => now,
      timers,
      ...overrides,
    });
    checks.push(check);
    return check;
  }

  /** A day passes and the timer fires. */
  async function nextDay(): Promise<void> {
    now += UPDATE_CHECK_INTERVAL_MS;
    await timers.tick();
  }

  async function writeSetting(file: string, value: boolean): Promise<void> {
    await fs.writeFile(
      file,
      JSON.stringify({ updates: { checkAutomatically: value } })
    );
  }

  test("sends nothing while the setting is unset, and asks", async () => {
    const check = create();
    check.start();
    await timers.tick();
    await nextDay();

    assert.strictEqual(requests, 0);
    const status = check.getStatusMessage();
    assert.strictEqual(
      status.automaticSetting,
      UPDATE_AUTOMATIC_SETTINGS.UNSET
    );
    assert.strictEqual(status.askConsent, true);
    assert.strictEqual(status.lastCheckedAt, undefined);
  });

  test("yes stores the setting, time and wording version, then checks once", async () => {
    const check = create();
    check.start();
    await timers.tick();

    await check.answerConsent(true);
    await timers.tick();

    assert.strictEqual(configService.getAll().updates.checkAutomatically, true);
    assert.deepStrictEqual((await store.read()).consent, {
      answeredAt: now,
      wordingVersion: UPDATE_CHECK_CONSENT_WORDING_VERSION,
    });
    assert.strictEqual(requests, 1);
    const status = posted[posted.length - 1]!;
    assert.strictEqual(status.automaticSetting, UPDATE_AUTOMATIC_SETTINGS.ON);
    assert.strictEqual(status.askConsent, false);
    assert.strictEqual(status.checking, false);
    assert.strictEqual(status.lastCheckedAt, now);
    assert.strictEqual(
      status.evaluation.status,
      UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE
    );
    assert.ok(posted.some((message) => message.checking));
  });

  test("no sends nothing", async () => {
    const check = create();
    check.start();
    await check.answerConsent(false);
    await timers.tick();
    await nextDay();

    assert.strictEqual(requests, 0);
    assert.strictEqual(
      check.getStatusMessage().automaticSetting,
      UPDATE_AUTOMATIC_SETTINGS.OFF
    );
    assert.strictEqual(check.getStatusMessage().askConsent, false);
  });

  test("a workspace settings file can't turn checks on", async () => {
    await writeSetting(workspaceFile, true);
    const check = create();
    check.start();
    await timers.tick();

    assert.strictEqual(requests, 0);
    assert.strictEqual(
      check.getStatusMessage().automaticSetting,
      UPDATE_AUTOMATIC_SETTINGS.UNSET
    );
    await assert.rejects(
      configService.set(SETTING, true, SETTING_SCOPES.WORKSPACE),
      /user-scope only/
    );
  });

  test("another process turning the setting off stops the next request", async () => {
    await writeSetting(userFile, true);
    const check = create();
    check.start();
    await timers.tick();
    assert.strictEqual(requests, 1);

    await writeSetting(userFile, false);
    await nextDay();

    assert.strictEqual(requests, 1);
    assert.strictEqual(
      posted[posted.length - 1]!.automaticSetting,
      UPDATE_AUTOMATIC_SETTINGS.OFF
    );
  });

  test("turning the setting off while the attempt is claimed stops the request", async () => {
    await writeSetting(userFile, true);
    const claim = store.claimAutomaticAttempt.bind(store);
    store.claimAutomaticAttempt = async (time) => {
      await writeSetting(userFile, false);
      return claim(time);
    };
    const check = create();
    check.start();
    await timers.tick();

    assert.strictEqual(requests, 0);
  });

  test("generic writes and resets reach the schedule", async () => {
    const check = create();
    check.start();
    await timers.tick();

    await configService.set(SETTING, true, SETTING_SCOPES.USER);
    await timers.tick();
    assert.strictEqual(requests, 1);

    await configService.set(SETTING, undefined, SETTING_SCOPES.USER);
    await nextDay();
    assert.strictEqual(requests, 1);
    assert.strictEqual(check.getStatusMessage().askConsent, true);
  });

  test("a manual check works while checks are off", async () => {
    const check = create();
    await check.checkNow();

    assert.strictEqual(requests, 1);
    assert.strictEqual(check.getStatusMessage().lastCheckedAt, now);
  });

  test("notices a newer version on disk without a request", async () => {
    const check = create();
    check.start();
    await timers.tick();

    await installVersion("1.2.0");
    await timers.tick();

    assert.deepStrictEqual(posted[posted.length - 1]!.evaluation, {
      status: UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING,
      installedVersion: "1.2.0",
      runningVersion: "1.0.0",
    });
    assert.strictEqual(requests, 0);

    // A package.json that can't be read counts as the running version.
    await fs.rm(path.join(root, "package.json"));
    await check.refresh();
    assert.strictEqual(
      check.getStatusMessage().evaluation.status,
      UPDATE_CHECK_STATUSES.NOT_CHECKED
    );
  });

  test("turning checks off keeps the record of the agreement", async () => {
    const check = create();
    await check.answerConsent(true);
    const agreed = (await store.read()).consent;
    now += 1000;
    await check.answerConsent(false);

    assert.deepStrictEqual((await store.read()).consent, agreed);
    assert.strictEqual(
      check.getStatusMessage().automaticSetting,
      UPDATE_AUTOMATIC_SETTINGS.OFF
    );
  });

  test("doesn't ask when a newer ctrlyoke owns the settings file", async () => {
    await fs.writeFile(userFile, JSON.stringify({ schemaVersion: 9999 }));
    assert.strictEqual(create().getStatusMessage().askConsent, false);
  });

  test("a dev build never asks or checks automatically", async () => {
    await writeSetting(userFile, true);
    const check = create({ isDevBuild: true });
    check.start();
    await timers.tick();
    assert.strictEqual(requests, 0);

    await fs.rm(userFile);
    assert.strictEqual(check.getStatusMessage().askConsent, false);
  });

  test("records no answer when the setting can't be saved", async () => {
    await fs.writeFile(userFile, "{ not json");
    const check = create();

    await assert.rejects(check.answerConsent(true), /invalid JSON/);
    assert.strictEqual((await store.read()).consent, undefined);
  });

  function buildRouter(
    updateCheck: HostedUpdateCheck | undefined,
    broadcast: unknown[]
  ): DashboardMessageRouter {
    return new DashboardMessageRouter(
      (message) => broadcast.push(message),
      {} as any,
      {} as any,
      () => undefined,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} },
      undefined,
      undefined,
      {
        actions: {
          openWorkspaceTarget: async () => ({ status: "unsupported" }),
        },
        getNamedRoots: () => [],
        updateCheck,
      }
    );
  }

  test("a failed manual check reaches only the asking client", async () => {
    failure = new Error("Could not check npm for updates: offline");
    const broadcast: unknown[] = [];
    const replies: unknown[] = [];
    const router = buildRouter(create(), broadcast);

    await router.route(
      { type: MESSAGE_TYPES.CHECK_FOR_UPDATES },
      { postMessage: (message) => replies.push(message) }
    );
    const deadline = Date.now() + 10_000;
    while (replies.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    assert.deepStrictEqual(replies, [
      {
        type: MESSAGE_TYPES.UPDATE_CHECK_ACTION_FAILED,
        action: UPDATE_CHECK_ACTIONS.CHECK,
        error: "Could not check npm for updates: offline",
      },
    ]);
    assert.deepStrictEqual(broadcast, []);
  });

  test("the router saves an answer only when it is a boolean", async () => {
    const router = buildRouter(create(), []);
    await router.route({
      type: MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT,
      enabled: "yes",
    });
    assert.strictEqual((await store.read()).consent, undefined);

    await router.route({
      type: MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT,
      enabled: false,
    });
    assert.strictEqual(
      configService.getAll().updates.checkAutomatically,
      false
    );
    assert.ok((await store.read()).consent);
  });

  test("a router without the port ignores the messages", async () => {
    const replies: unknown[] = [];
    const router = buildRouter(undefined, replies);

    await router.route({ type: MESSAGE_TYPES.CHECK_FOR_UPDATES });
    await router.route({
      type: MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT,
      enabled: true,
    });

    assert.deepStrictEqual(replies, []);
    assert.strictEqual(
      configService.getAll().updates.checkAutomatically,
      undefined
    );
  });
});
