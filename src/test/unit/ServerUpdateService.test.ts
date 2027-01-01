import * as assert from "assert";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { suite, test } from "mocha";
import {
  createServerProcessReplacer,
  formatRestartedVersionLine,
  SERVER_REPLACEMENT_CHECK_FAILED,
} from "../../cli/ServerCommand";
import type { ProcessReplacementRequest } from "../../cli/ServerProcessReplacement";
import {
  formatInstallCommand,
  SERVER_UPDATE_MESSAGES,
  ServerUpdateService,
  type ServerUpdateServiceOptions,
} from "../../platform/ServerUpdateService";
import {
  MESSAGE_TYPES,
  PROCESS_REPLACEMENT_STATUSES,
} from "../../types/DashboardConstants";
import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_PREFLIGHT_REASONS,
  SERVER_UPDATE_STAGES,
  SERVER_UPDATE_STATUSES,
  type ProcessReplacementResult,
  type ServerUpdateState,
} from "../../types/ServerUpdateTypes";
import {
  UPDATE_AUTOMATIC_SETTINGS,
  UPDATE_CHECK_STATUSES,
  type UpdateCheckEvaluation,
} from "../../types/UpdateCheckTypes";
import { SERVER_UPDATE_SMOKE_FAILURES } from "../../utils/ServerUpdateSmokeTest";
import { SERVER_UPDATE_INSTALL_FAILURES } from "../../utils/ServerUpdateInstaller";
import { FakeUpdateCheckTimers } from "../helpers/fakeUpdateCheckTimers";

const AVAILABLE: UpdateCheckEvaluation = {
  status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
  latestVersion: "1.1.0",
};

function installedNotRunning(version: string): UpdateCheckEvaluation {
  return {
    status: UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING,
    installedVersion: version,
    runningVersion: "1.0.0",
  };
}

/** A service whose every outside step is recorded instead of done. */
class Harness {
  readonly steps: string[] = [];
  readonly printed: string[] = [];
  readonly states: ServerUpdateState[] = [];
  readonly timers = new FakeUpdateCheckTimers();
  evaluation: UpdateCheckEvaluation = AVAILABLE;
  onDisk = "1.0.0";
  running = 0;
  possible = true;
  installFails = false;
  smokeFails = false;
  supported = true;
  checkProblem: string | undefined;
  replacement: ProcessReplacementResult = {
    status: PROCESS_REPLACEMENT_STATUSES.REPLACED,
  };
  /** Runs inside the install, e.g. to start a workflow during it. */
  duringInstall: () => void | Promise<void> = () => {};
  readonly service: ServerUpdateService;

  constructor(overrides: Partial<ServerUpdateServiceOptions> = {}) {
    this.service = new ServerUpdateService({
      updateCheck: {
        refresh: async () => {},
        getStatusMessage: () => ({
          type: MESSAGE_TYPES.UPDATE_CHECK_STATUS_UPDATED,
          evaluation: this.evaluation,
          checking: false,
          runningVersion: "1.0.0",
          automaticSetting: UPDATE_AUTOMATIC_SETTINGS.OFF,
          askConsent: false,
        }),
      },
      replacer: {
        isSupported: () => this.supported,
        print: (message) => {
          this.steps.push("print");
          this.printed.push(message);
        },
        check: () => this.checkProblem,
        replace: async () => {
          this.steps.push("replace");
          return this.replacement;
        },
      },
      packageRoot: "/package",
      isDevBuild: false,
      countRunningWorkflows: () => this.running,
      prepareRestart: async (version) => {
        this.steps.push("prepare");
        return () => this.steps.push(`announce ${version}`);
      },
      preflight: async () => {
        this.steps.push("preflight");
        return this.possible
          ? { possible: true, npmPath: "/npm", packageRoot: "/package" }
          : {
              possible: false,
              reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_WRITABLE,
            };
      },
      install: async (npmPath, version, packageRoot) => {
        this.steps.push(`install ${version} ${npmPath} ${packageRoot}`);
        await this.duringInstall();
        this.onDisk = version;
        if (this.installFails) {
          return {
            ok: false,
            reason: SERVER_UPDATE_INSTALL_FAILURES.INSTALL_FAILED,
            versionOnDisk: version,
            output: "npm ERR!",
          };
        }
        this.evaluation = installedNotRunning(version);
        return { ok: true, version, output: "" };
      },
      smokeTest: async (_root, _node, version) => {
        this.steps.push(`smoke ${version}`);
        return this.smokeFails
          ? {
              ok: false,
              reason: SERVER_UPDATE_SMOKE_FAILURES.CRASHED,
              output: "SyntaxError",
            }
          : { ok: true, output: version };
      },
      installedVersion: () => this.onDisk,
      timers: this.timers,
      ...overrides,
    });
    this.service.subscribe((state) => this.states.push(state));
  }

  /** Waits for the service to reach a status. */
  async reach(status: ServerUpdateState["status"]): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (this.service.getState().status !== status) {
      if (Date.now() > deadline) throw new Error(`Never reached ${status}`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
}

const UPDATE_STEPS = [
  "preflight",
  "install 1.1.0 /npm /package",
  "smoke 1.1.0",
  "prepare",
  "print",
  "announce 1.1.0",
  "replace",
];

suite("ServerUpdateService", () => {
  test("installs, checks, announces, and replaces in order", async () => {
    const harness = new Harness();
    const state = await harness.service.updateAndRestart();

    assert.deepStrictEqual(harness.steps, UPDATE_STEPS);
    assert.deepStrictEqual(state, {
      status: SERVER_UPDATE_STATUSES.RESTARTING,
      operation: SERVER_UPDATE_OPERATIONS.UPDATE,
      version: "1.1.0",
    });
    assert.ok(harness.printed[0]!.includes("npm install -g ctrlyoke@1.0.0"));
    assert.deepStrictEqual(
      [...new Set(harness.states.map((entry) => entry.status))],
      [
        SERVER_UPDATE_STATUSES.INSTALLING,
        SERVER_UPDATE_STATUSES.CHECKING,
        SERVER_UPDATE_STATUSES.RESTARTING,
      ]
    );
  });

  test("without waiting, running workflows don't hold the update back", async () => {
    const harness = new Harness();
    harness.running = 2;
    await harness.service.updateAndRestart();
    assert.deepStrictEqual(harness.steps, UPDATE_STEPS);
  });

  test("refuses when there is no available update", async () => {
    for (const evaluation of [
      { status: UPDATE_CHECK_STATUSES.NOT_CHECKED },
      { status: UPDATE_CHECK_STATUSES.UP_TO_DATE, latestVersion: "1.0.0" },
      {
        status: UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED,
        latestVersion: "2.0.0",
        requiredNodeRange: ">=99",
      },
      installedNotRunning("1.1.0"),
    ] satisfies UpdateCheckEvaluation[]) {
      const harness = new Harness();
      harness.evaluation = evaluation;
      const state = await harness.service.updateAndRestart();

      assert.deepStrictEqual(harness.steps, [], evaluation.status);
      assert.strictEqual(state.status, SERVER_UPDATE_STATUSES.FAILED);
      assert.strictEqual(
        "message" in state && state.message,
        SERVER_UPDATE_MESSAGES.NO_UPDATE
      );
    }
  });

  test("takes no version from the caller", async () => {
    const harness = new Harness();
    const smuggled = {
      whenIdle: false,
      version: "6.6.6",
      registry: "https://example.invalid",
    };
    await harness.service.updateAndRestart(smuggled);
    assert.deepStrictEqual(harness.steps, UPDATE_STEPS);
  });

  test("a failed stage leaves the server running and says how to repair", async () => {
    const cases: Array<{
      arrange: (harness: Harness) => void;
      stage: string;
      repair: string | undefined;
      onDisk: string;
      output?: string;
    }> = [
      {
        arrange: (harness) => (harness.possible = false),
        stage: SERVER_UPDATE_STAGES.PREFLIGHT,
        repair: formatInstallCommand("1.1.0"),
        onDisk: "1.0.0",
      },
      {
        arrange: (harness) => (harness.installFails = true),
        stage: SERVER_UPDATE_STAGES.INSTALL,
        repair: formatInstallCommand("1.0.0"),
        onDisk: "1.1.0",
        output: "npm ERR!",
      },
      {
        arrange: (harness) => (harness.smokeFails = true),
        stage: SERVER_UPDATE_STAGES.CHECK,
        repair: formatInstallCommand("1.0.0"),
        onDisk: "1.1.0",
        output: "SyntaxError",
      },
      {
        arrange: (harness) => (harness.checkProblem = "missing"),
        stage: SERVER_UPDATE_STAGES.RESTART,
        repair: formatInstallCommand("1.1.0"),
        onDisk: "1.1.0",
      },
    ];
    for (const { arrange, stage, repair, onDisk, output } of cases) {
      const harness = new Harness();
      arrange(harness);
      const state = await harness.service.updateAndRestart();

      assert.ok(state.status === SERVER_UPDATE_STATUSES.FAILED, stage);
      assert.strictEqual(state.stage, stage);
      assert.strictEqual(state.repairCommand, repair, stage);
      assert.strictEqual(state.versionOnDisk, onDisk, stage);
      assert.strictEqual(state.output, output, stage);
      assert.ok(state.message, stage);
      assert.ok(
        !harness.steps.includes("replace") &&
          !harness.steps.some((step) => step.startsWith("announce")),
        stage
      );
    }
  });

  test("an unexpected error while preparing fails the restart stage", async () => {
    const harness = new Harness({
      prepareRestart: async () => {
        throw new Error("no certificate");
      },
    });
    const state = await harness.service.updateAndRestart();
    assert.ok(state.status === SERVER_UPDATE_STATUSES.FAILED);
    assert.strictEqual(state.stage, SERVER_UPDATE_STAGES.RESTART);
    assert.ok(!harness.steps.includes("replace"));
  });

  test("reports a replacement that didn't happen", async () => {
    const harness = new Harness();
    harness.replacement = {
      status: PROCESS_REPLACEMENT_STATUSES.CHECK_FAILED,
      reason: "Could not list processes",
    };
    const state = await harness.service.updateAndRestart();
    assert.ok(state.status === SERVER_UPDATE_STATUSES.FAILED);
    assert.strictEqual(state.stage, SERVER_UPDATE_STAGES.RESTART);
    assert.strictEqual(state.message, "Could not list processes");
  });

  test("a second request returns the current state", async () => {
    const harness = new Harness();
    const first = harness.service.updateAndRestart();
    const second = await harness.service.updateAndRestart();
    const third = await harness.service.restartToFinishUpdate();
    assert.strictEqual(second.status, SERVER_UPDATE_STATUSES.INSTALLING);
    assert.strictEqual(third.status, SERVER_UPDATE_STATUSES.INSTALLING);
    await first;
    assert.deepStrictEqual(harness.steps, UPDATE_STEPS);
  });

  test("waits until no workflow is running", async () => {
    const harness = new Harness();
    harness.running = 2;
    const done = harness.service.updateAndRestart({ whenIdle: true });
    await harness.reach(SERVER_UPDATE_STATUSES.WAITING);
    assert.deepStrictEqual(harness.service.getState(), {
      status: SERVER_UPDATE_STATUSES.WAITING,
      operation: SERVER_UPDATE_OPERATIONS.UPDATE,
      version: "1.1.0",
      installed: false,
      runningWorkflows: 2,
    });
    assert.strictEqual(harness.service.isApplying(), false);

    harness.running = 1;
    await harness.timers.tick();
    assert.deepStrictEqual(harness.steps, []);
    const state = harness.service.getState();
    assert.strictEqual(
      "runningWorkflows" in state && state.runningWorkflows,
      1
    );

    harness.running = 0;
    for (const [id, poll] of [...harness.timers.callbacks]) {
      harness.timers.callbacks.delete(id);
      poll();
    }
    await done;
    assert.deepStrictEqual(harness.steps, UPDATE_STEPS);
  });

  test("a wait can be canceled, and disposing ends it", async () => {
    const harness = new Harness();
    harness.running = 1;
    const done = harness.service.updateAndRestart({ whenIdle: true });
    await harness.reach(SERVER_UPDATE_STATUSES.WAITING);

    assert.strictEqual(harness.service.cancelWaiting(), true);
    assert.strictEqual(
      harness.service.getState().status,
      SERVER_UPDATE_STATUSES.IDLE
    );
    assert.strictEqual(harness.timers.callbacks.size, 0);
    assert.strictEqual((await done).status, SERVER_UPDATE_STATUSES.IDLE);
    assert.strictEqual(harness.service.cancelWaiting(), false);

    const again = harness.service.updateAndRestart({ whenIdle: true });
    await harness.reach(SERVER_UPDATE_STATUSES.WAITING);
    harness.service.dispose();
    await again;
    assert.strictEqual(harness.timers.callbacks.size, 0);
    assert.deepStrictEqual(harness.steps, []);
  });

  test("a run that starts during the install is waited for, not stopped", async () => {
    const harness = new Harness();
    harness.duringInstall = () => {
      harness.running = 1;
    };
    const done = harness.service.updateAndRestart({ whenIdle: true });
    await harness.reach(SERVER_UPDATE_STATUSES.WAITING);
    const state = harness.service.getState();
    assert.strictEqual("installed" in state && state.installed, true);
    assert.ok(!harness.steps.includes("replace"));
    assert.ok(!harness.steps.some((step) => step.startsWith("announce")));

    harness.running = 0;
    for (const [id, poll] of [...harness.timers.callbacks]) {
      harness.timers.callbacks.delete(id);
      poll();
    }
    await done;
    // Installed once, and checked again before the restart.
    assert.deepStrictEqual(harness.steps, [
      "preflight",
      "install 1.1.0 /npm /package",
      "smoke 1.1.0",
      "prepare",
      "smoke 1.1.0",
      "prepare",
      "print",
      "announce 1.1.0",
      "replace",
    ]);
  });

  test("restarting to finish an update installs nothing", async () => {
    const harness = new Harness();
    harness.evaluation = installedNotRunning("1.2.0");
    const state = await harness.service.restartToFinishUpdate();

    assert.deepStrictEqual(harness.steps, [
      "smoke 1.2.0",
      "prepare",
      "print",
      "announce 1.2.0",
      "replace",
    ]);
    assert.strictEqual(state.status, SERVER_UPDATE_STATUSES.RESTARTING);
  });

  test("restart to finish needs an installed version and execve", async () => {
    const nothing = new Harness();
    const refused = await nothing.service.restartToFinishUpdate();
    assert.strictEqual(
      "message" in refused && refused.message,
      SERVER_UPDATE_MESSAGES.NOTHING_INSTALLED
    );

    const unsupported = new Harness();
    unsupported.evaluation = installedNotRunning("1.2.0");
    unsupported.supported = false;
    const state = await unsupported.service.restartToFinishUpdate();
    assert.strictEqual(
      "message" in state && state.message,
      SERVER_UPDATE_MESSAGES.RESTART_UNSUPPORTED
    );
    assert.deepStrictEqual(unsupported.steps, []);
  });

  test("a development build can't update in one click", async () => {
    const harness = new Harness({ isDevBuild: true });
    assert.deepStrictEqual(await harness.service.preflight(), {
      possible: false,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.DEV_BUILD,
    });
    await harness.service.updateAndRestart();
    assert.deepStrictEqual(harness.steps, []);
  });

  test("the replacer passes this server's ID to the new process", async () => {
    const requests: ProcessReplacementRequest[] = [];
    let canExec = true;
    const runtime = {
      hostInstanceId: "this-server",
      closeServer: () => {},
      killTerminals: () => {},
      waitForTerminalExits: async () => true,
      closeTerminalDescriptors: () => {},
    };
    const replacer = createServerProcessReplacer(
      () => ({ runtime, shutdown: () => true }),
      {
        findExecve: () => () => {},
        canExec: () => canExec,
        commandLine: ({ replacedHostInstanceId }) => ({
          executable: "/node",
          args: ["cli.js", "server"],
          environment: { REPLACED: replacedHostInstanceId },
          cwd: "/",
        }),
        replace: async (request) => {
          requests.push(request);
          return { status: PROCESS_REPLACEMENT_STATUSES.REPLACED };
        },
      }
    );

    assert.strictEqual(replacer.isSupported(), true);
    await replacer.replace();
    assert.deepStrictEqual(requests[0]!.command, {
      executable: "/node",
      args: ["cli.js", "server"],
      env: { REPLACED: "this-server" },
    });
    assert.strictEqual(requests[0]!.check(), undefined);
    canExec = false;
    assert.strictEqual(replacer.check(), SERVER_REPLACEMENT_CHECK_FAILED);
    assert.ok(formatRestartedVersionLine("1.1.0").includes("1.1.0"));
  });

  test("no dashboard code calls the update service", async () => {
    // Nobody may start an update until a new Privacy Policy version allows it.
    const ui = path.resolve(__dirname, "../../../src/ui");
    for (const name of await fs.readdir(ui)) {
      if (!name.endsWith(".ts")) continue;
      const source = await fs.readFile(path.join(ui, name), "utf8");
      assert.doesNotMatch(source, /serverUpdate[?!]?\.(?!ts)\w/, name);
    }
  });
});
