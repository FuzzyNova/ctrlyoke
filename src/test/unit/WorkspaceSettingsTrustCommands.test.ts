import * as assert from "assert";
import { suite, test } from "mocha";
import {
  ensureWorkspaceSettingsDecided,
  ensureServerWorkspaceSettingsDecided,
  trustWorkspaceSettingsCommand,
} from "../../cli/WorkspaceSettingsTrustCommands";
import type { WorkspaceSensitiveSettingState } from "../../config/CtrlYokeConfigService";
import {
  collectWorkspaceSensitiveSettingRequests,
  type WorkspaceSensitiveSettingRequest,
} from "../../config/WorkspaceSensitiveSettings";
import type { WorkspaceSettingsTrustAccess } from "../../config/WorkspaceSettingsTrust";
import { SETTING_PATHS, TRUST_DECISIONS } from "../../types/DashboardConstants";
import { RecordingCliTrustIo } from "../helpers/RecordingCliTrustIo";

const WORKSPACE = "workspace-root";

function state(
  summary: string,
  decision?: WorkspaceSensitiveSettingState["decision"],
  settingPath = "terminal.shellExecutable"
): WorkspaceSensitiveSettingState {
  return {
    request: {
      settingPath,
      fingerprint: summary,
      summary,
      detail: `detail: ${summary}`,
    },
    decision,
  };
}

class RecordingDependencies implements WorkspaceSettingsTrustAccess {
  approved: string[] = [];
  denied: string[] = [];

  constructor(private readonly states: WorkspaceSensitiveSettingState[]) {}

  async loadStates(): Promise<WorkspaceSensitiveSettingState[]> {
    return this.states;
  }

  async recordDecisions(
    workspaceRoot: string,
    approved: readonly WorkspaceSensitiveSettingRequest[],
    denied: readonly WorkspaceSensitiveSettingRequest[]
  ): Promise<void> {
    assert.strictEqual(workspaceRoot, WORKSPACE);
    this.approved.push(...approved.map((request) => request.summary));
    this.denied.push(...denied.map((request) => request.summary));
  }
}

suite("WorkspaceSettingsTrustCommands review of default folders", () => {
  // Longer than the one-line summary keeps, so a test that passes only shows
  // the path in full.
  const LONG_FOLDER = `/shared/${"folder-".repeat(30)}`;
  const SHORT_FOLDER = "/shared/notes";

  /** The request the workspace's default list really produces. */
  function folderRequest(): WorkspaceSensitiveSettingRequest {
    const requests = collectWorkspaceSensitiveSettingRequests(
      { defaults: { trustedExternalRoots: [SHORT_FOLDER, LONG_FOLDER] } },
      {}
    );
    assert.strictEqual(requests.length, 1);
    return requests[0]!;
  }

  function folderStates() {
    return [{ request: folderRequest(), decision: undefined }];
  }

  test("lists the setting with every folder in full", async () => {
    const io = new RecordingCliTrustIo(false);
    await trustWorkspaceSettingsCommand(
      WORKSPACE,
      {},
      io,
      new RecordingDependencies(folderStates())
    );
    const printed = io.err.join("\n");
    assert.ok(printed.includes(SHORT_FOLDER), printed);
    assert.ok(printed.includes(LONG_FOLDER), printed);
  });

  test("approves the setting when the user answers yes", async () => {
    const io = new RecordingCliTrustIo(true, [true]);
    const dependencies = new RecordingDependencies(folderStates());
    await trustWorkspaceSettingsCommand(WORKSPACE, {}, io, dependencies);
    assert.ok(io.questions[0]!.includes(LONG_FOLDER));
    assert.deepStrictEqual(dependencies.approved, [folderRequest().summary]);
    assert.deepStrictEqual(dependencies.denied, []);
  });

  test("denies the setting when the user answers no", async () => {
    const io = new RecordingCliTrustIo(true, [false]);
    const dependencies = new RecordingDependencies(folderStates());
    await trustWorkspaceSettingsCommand(WORKSPACE, {}, io, dependencies);
    assert.deepStrictEqual(dependencies.denied, [folderRequest().summary]);
    assert.deepStrictEqual(dependencies.approved, []);
  });

  test("--yes approves the setting without asking", async () => {
    const io = new RecordingCliTrustIo(false);
    const dependencies = new RecordingDependencies(folderStates());
    await trustWorkspaceSettingsCommand(
      WORKSPACE,
      { yes: true },
      io,
      dependencies
    );
    assert.deepStrictEqual(io.questions, []);
    assert.deepStrictEqual(dependencies.approved, [folderRequest().summary]);
  });
});

suite("WorkspaceSettingsTrustCommands", () => {
  suite("ensureWorkspaceSettingsDecided", () => {
    test("proceeds silently when nothing is undecided", async () => {
      const io = new RecordingCliTrustIo(false);
      const result = await ensureWorkspaceSettingsDecided(
        WORKSPACE,
        io,
        new RecordingDependencies([state("a", TRUST_DECISIONS.DENY)])
      );
      assert.strictEqual(result, undefined);
      assert.deepStrictEqual(io.err, []);
    });

    test("fails closed with exit code 2 when it cannot ask", async () => {
      const io = new RecordingCliTrustIo(false);
      const dependencies = new RecordingDependencies([state("shell: ./evil")]);
      const result = await ensureWorkspaceSettingsDecided(
        WORKSPACE,
        io,
        dependencies
      );
      assert.strictEqual(result, 2);
      assert.ok(io.err.some((line) => line.includes("shell: ./evil")));
      assert.ok(
        io.err.some((line) => line.includes("trust-workspace-settings"))
      );
      assert.deepStrictEqual(dependencies.approved, []);
      assert.deepStrictEqual(dependencies.denied, []);
    });

    test("asks about each undecided value in a terminal and continues", async () => {
      const io = new RecordingCliTrustIo(true, [true, false]);
      const dependencies = new RecordingDependencies([
        state("first"),
        state("decided", TRUST_DECISIONS.ALLOW),
        state("second"),
      ]);
      const result = await ensureWorkspaceSettingsDecided(
        WORKSPACE,
        io,
        dependencies
      );
      assert.strictEqual(result, undefined);
      assert.strictEqual(io.questions.length, 2);
      assert.deepStrictEqual(dependencies.approved, ["first"]);
      assert.deepStrictEqual(dependencies.denied, ["second"]);
    });

    test("run gate skips pending server settings", async () => {
      const io = new RecordingCliTrustIo(false);
      const dependencies = new RecordingDependencies([
        state("server bind", undefined, SETTING_PATHS.SERVER_BIND_ADDRESS),
        state("shell"),
      ]);
      const result = await ensureWorkspaceSettingsDecided(
        WORKSPACE,
        io,
        dependencies
      );
      assert.strictEqual(result, 2);
      assert.ok(io.err.some((line) => line.includes("shell")));
      assert.ok(!io.err.some((line) => line.includes("server bind")));
    });

    test("server gate warns and proceeds with pending values when non-interactive", async () => {
      const io = new RecordingCliTrustIo(false);
      const dependencies = new RecordingDependencies([
        state("bind address", undefined, SETTING_PATHS.SERVER_BIND_ADDRESS),
      ]);
      await ensureServerWorkspaceSettingsDecided(WORKSPACE, io, dependencies);
      assert.ok(
        io.err.some((line) => line.includes("trust-workspace-settings"))
      );
      assert.ok(io.err.some((line) => line.includes("safe values")));
      assert.deepStrictEqual(dependencies.approved, []);
      assert.deepStrictEqual(dependencies.denied, []);
    });

    test("server gate asks and records an interactive decision", async () => {
      const io = new RecordingCliTrustIo(true, [true]);
      const dependencies = new RecordingDependencies([
        state("bind address", undefined, SETTING_PATHS.SERVER_BIND_ADDRESS),
      ]);
      await ensureServerWorkspaceSettingsDecided(WORKSPACE, io, dependencies);
      assert.strictEqual(io.questions.length, 1);
      assert.deepStrictEqual(dependencies.approved, ["bind address"]);
    });
  });

  suite("trustWorkspaceSettingsCommand", () => {
    test("reports nothing to review", async () => {
      const io = new RecordingCliTrustIo(true);
      const code = await trustWorkspaceSettingsCommand(
        WORKSPACE,
        {},
        io,
        new RecordingDependencies([state("a", TRUST_DECISIONS.ALLOW)])
      );
      assert.strictEqual(code, 0);
      assert.ok(io.out[0]!.includes("--all"));
    });

    test("--yes allows every undecided value without asking", async () => {
      const io = new RecordingCliTrustIo(false);
      const dependencies = new RecordingDependencies([
        state("a"),
        state("b", TRUST_DECISIONS.DENY),
      ]);
      const code = await trustWorkspaceSettingsCommand(
        WORKSPACE,
        { yes: true },
        io,
        dependencies
      );
      assert.strictEqual(code, 0);
      assert.deepStrictEqual(dependencies.approved, ["a"]);
      assert.deepStrictEqual(io.questions, []);
    });

    test("prints complete details for --yes, non-TTY, and interactive approval", async () => {
      const fullValue = `command: node ${"x".repeat(240)}\nargs: --settings ${"a".repeat(240)}`;
      const approvedIo = new RecordingCliTrustIo(false);
      const approvedState = state("Hook: command: node …");
      approvedState.request.detail = fullValue;
      await trustWorkspaceSettingsCommand(
        WORKSPACE,
        { yes: true },
        approvedIo,
        new RecordingDependencies([approvedState])
      );
      assert.ok(approvedIo.out.join("\n").includes(fullValue.split("\n")[0]!));
      assert.ok(approvedIo.out.join("\n").includes("--settings "));
      assert.ok(approvedIo.out.join("\n").includes("a".repeat(240)));

      const listedIo = new RecordingCliTrustIo(false);
      await trustWorkspaceSettingsCommand(
        WORKSPACE,
        {},
        listedIo,
        new RecordingDependencies([approvedState])
      );
      assert.ok(listedIo.err.join("\n").includes(fullValue.split("\n")[0]!));
      assert.ok(listedIo.err.join("\n").includes("--settings "));
      assert.ok(listedIo.err.join("\n").includes("a".repeat(240)));

      const interactiveIo = new RecordingCliTrustIo(true, [true]);
      await trustWorkspaceSettingsCommand(
        WORKSPACE,
        {},
        interactiveIo,
        new RecordingDependencies([approvedState])
      );
      assert.ok(
        interactiveIo.questions[0]!.includes(fullValue.split("\n")[0]!)
      );
      assert.ok(interactiveIo.questions[0]!.includes("--settings "));
      assert.ok(interactiveIo.questions[0]!.includes("a".repeat(240)));
    });

    test("--all re-asks about decided values, showing the current answer", async () => {
      const io = new RecordingCliTrustIo(true, [true]);
      const dependencies = new RecordingDependencies([
        state("b", TRUST_DECISIONS.DENY),
      ]);
      const code = await trustWorkspaceSettingsCommand(
        WORKSPACE,
        { all: true },
        io,
        dependencies
      );
      assert.strictEqual(code, 0);
      assert.ok(io.questions[0]!.includes("[denied]"));
      assert.deepStrictEqual(dependencies.approved, ["b"]);
    });

    test("refuses to guess without a terminal", async () => {
      const io = new RecordingCliTrustIo(false);
      const code = await trustWorkspaceSettingsCommand(
        WORKSPACE,
        {},
        io,
        new RecordingDependencies([
          state(
            "Default sandbox: false",
            undefined,
            SETTING_PATHS.DEFAULTS_SANDBOX
          ),
          state(
            "Default sandbox mode: workspace-write",
            undefined,
            SETTING_PATHS.DEFAULTS_SANDBOX_MODE
          ),
        ])
      );
      assert.strictEqual(code, 2);
      assert.ok(io.err.some((line) => line.includes("Default sandbox: false")));
      assert.ok(
        io.err.some((line) =>
          line.includes("Default sandbox mode: workspace-write")
        )
      );
    });
  });
});
