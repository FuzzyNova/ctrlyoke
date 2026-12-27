import * as assert from "assert";
import { spawn } from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";

interface HookRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface NotificationCase {
  harness: "claude" | "copilot" | "qwen";
  hookArgs: string[];
  payload: Record<string, unknown>;
  expectedNativeEvent: string;
  expectedTitle: string;
  expectedMessage: string;
  expectedType: string;
}

const scriptPath = (name: string): string =>
  path.resolve(__dirname, `../../scripts/${name}`);

type HookScriptHarness = NotificationCase["harness"] | "antigravity" | "codex";

const hookUtils = require("../../scripts/ctrlyoke-hook-utils.js") as {
  appendDebugLog(logPath: string, text: string): void;
  runDecisionHook(
    command: string,
    payload: string,
    debugLog: (message: string, data?: unknown) => void
  ): number;
};
const decisionFormat =
  require("../../scripts/ctrlyoke-hook-decision-format.js") as {
    noDecisionExitCode(harnessId: string): number;
  };

const HOOK_SCRIPTS: Record<HookScriptHarness, string> = {
  claude: scriptPath("ctrlyoke-claude-hook.js"),
  copilot: scriptPath("ctrlyoke-copilot-hook.js"),
  qwen: scriptPath("ctrlyoke-qwen-hook.js"),
  codex: scriptPath("ctrlyoke-codex-notify.js"),
  antigravity: scriptPath("ctrlyoke-antigravity-hook.js"),
};

function withoutCtrlyokeEnvironment(
  environment: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => !name.startsWith("CTRLYOKE_")
    )
  );
}

function runHook(
  harness: HookScriptHarness,
  notifyDir: string,
  hookArgs: string[],
  payload: Record<string, unknown>,
  env: NodeJS.ProcessEnv
): Promise<HookRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [HOOK_SCRIPTS[harness], notifyDir, ...hookArgs],
      {
        // Drop inherited CTRLYOKE_* variables: when the suite itself runs in
        // a ctrlyoke-launched harness, the parent's CTRLYOKE_NOTIFY_AWAITING_INPUT
        // turned every expected `notification` artifact into `awaitingInput`.
        env: { ...withoutCtrlyokeEnvironment(process.env), ...env },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      }
    );
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(Buffer.from(chunk)));
    child.once("error", reject);
    child.once("close", (code) =>
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      })
    );
    child.stdin.end(JSON.stringify(payload));
  });
}

async function readJsonFiles(directory: string): Promise<string[]> {
  try {
    return (await fs.readdir(directory)).filter((file) =>
      file.endsWith(".json")
    );
  } catch (error) {
    const typedError = error as NodeJS.ErrnoException;
    if (typedError.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function readArtifact(
  notifyDir: string,
  fileName: string
): Promise<Record<string, unknown>> {
  return JSON.parse(
    await fs.readFile(path.join(notifyDir, fileName), "utf8")
  ) as Record<string, unknown>;
}

function hookEnvironment(
  runId: string,
  enabledEvents: string,
  awaitingInputRule?: string
): NodeJS.ProcessEnv {
  return {
    CTRLYOKE_RUN_ID: runId,
    CTRLYOKE_WORKFLOW_ID: "workflow-notification-test",
    CTRLYOKE_WORKFLOW_NAME: "Notification Hook Test",
    CTRLYOKE_PROMPT_INDEX: "2",
    CTRLYOKE_PROMPT_NAME: "notification prompt",
    CTRLYOKE_HARNESS_ID: "test-harness",
    CTRLYOKE_NOTIFY_HOOK_EVENTS: enabledEvents,
    ...(awaitingInputRule
      ? { CTRLYOKE_NOTIFY_AWAITING_INPUT: awaitingInputRule }
      : {}),
  };
}

function shellQuote(value: string): string {
  return `"${value.replaceAll('"', '\\"')}"`;
}

suite("hook debug log cap", () => {
  test("moves a full log to a single backup", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-cap-"));
    const logPath = path.join(directory, "hook-debug.log");
    const backupPath = path.join(directory, "hook-debug.old.log");
    try {
      await fs.writeFile(backupPath, "previous");
      hookUtils.appendDebugLog(logPath, "first");
      assert.strictEqual(await fs.readFile(backupPath, "utf8"), "previous");

      await fs.truncate(logPath, 20 * 1024 * 1024);
      hookUtils.appendDebugLog(logPath, "second");
      assert.strictEqual(await fs.readFile(logPath, "utf8"), "second");
      assert.strictEqual((await fs.stat(backupPath)).size, 20 * 1024 * 1024);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});

suite("notification hook scripts", () => {
  let tempDirectory: string;

  setup(async () => {
    tempDirectory = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-notification-hooks-")
    );
  });

  teardown(async () => {
    await fs.rm(tempDirectory, { recursive: true, force: true });
  });

  test("decision-hook failures emit no output, record an error artifact, and use each harness's no-decision code", async () => {
    const childProcess =
      require("child_process") as typeof import("child_process");
    const mutableChildProcess = childProcess as unknown as {
      spawnSync: typeof childProcess.spawnSync;
    };
    const originalSpawnSync = childProcess.spawnSync;
    const originalEnvironment = { ...process.env };
    const logEntries: unknown[] = [];
    const debugLog = (_message: string, data?: unknown): void => {
      logEntries.push(data);
    };
    const notifyDir = path.join(tempDirectory, "decision-failure");
    await fs.mkdir(notifyDir, { recursive: true });
    Object.assign(process.env, hookEnvironment("decision-run", ""), {
      CTRLYOKE_NOTIFY_DIR: notifyDir,
      CTRLYOKE_HARNESS_ID: "claude-cli",
    });
    try {
      const cases = [
        {
          name: "signal kill",
          result: {
            status: null,
            signal: "SIGTERM",
            stdout: "partial",
            stderr: "killed",
          },
        },
        {
          name: "nonzero exit",
          result: {
            status: 1,
            signal: null,
            stdout: "partial",
            stderr: "failed",
          },
        },
        {
          name: "spawn error",
          result: {
            status: null,
            signal: null,
            error: Object.assign(new Error("missing"), { code: "ENOENT" }),
            stdout: "",
            stderr: "spawn stderr",
          },
        },
        {
          name: "oversized output",
          result: {
            status: null,
            signal: null,
            error: Object.assign(new Error("buffer exceeded"), {
              code: "ENOBUFS",
            }),
            stdout: "partial",
            stderr: "",
          },
        },
        {
          name: "timeout",
          result: {
            status: null,
            signal: "SIGTERM",
            error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
            stdout: "partial",
            stderr: "",
          },
        },
      ];
      for (const testCase of cases) {
        mutableChildProcess.spawnSync = (() =>
          testCase.result) as unknown as typeof childProcess.spawnSync;
        assert.strictEqual(
          hookUtils.runDecisionHook("hook", "{}", debugLog),
          0,
          testCase.name
        );
      }
      const artifacts = await readJsonFiles(notifyDir);
      assert.strictEqual(artifacts.length, cases.length);
      assert.strictEqual(
        (await readArtifact(notifyDir, artifacts[0])).hookEvent,
        "error"
      );
      assert.ok(
        logEntries.some((entry) => JSON.stringify(entry).includes("stderr"))
      );

      mutableChildProcess.spawnSync = (() => ({
        status: 0,
        signal: null,
        stdout: '{"decision":"deny"}',
        stderr: "",
      })) as unknown as typeof childProcess.spawnSync;
      assert.strictEqual(hookUtils.runDecisionHook("hook", "{}", debugLog), 0);
      mutableChildProcess.spawnSync = (() => ({
        status: 2,
        signal: null,
        stdout: '{"decision":"deny"}',
        stderr: "",
      })) as unknown as typeof childProcess.spawnSync;
      assert.strictEqual(hookUtils.runDecisionHook("hook", "{}", debugLog), 2);

      for (const harnessId of [
        "claude-cli",
        "copilot-cli",
        "codex-cli",
        "qwen-cli",
        "antigravity-cli",
        "opencode-cli",
      ]) {
        assert.strictEqual(
          decisionFormat.noDecisionExitCode(harnessId),
          0,
          harnessId
        );
      }
    } finally {
      mutableChildProcess.spawnSync = originalSpawnSync;
      for (const name of Object.keys(process.env)) {
        if (name.startsWith("CTRLYOKE_")) delete process.env[name];
      }
      Object.assign(process.env, originalEnvironment);
    }
  });

  test("discards partial decision-hook stdout when the hook exits unsuccessfully", async () => {
    const notifyDir = path.join(tempDirectory, "decision-hook-partial-output");
    const userHook = path.join(tempDirectory, "decision-hook-fails.js");
    await fs.mkdir(notifyDir, { recursive: true });
    await fs.writeFile(
      userHook,
      'process.stdout.write("partial decision"); process.stderr.write("hook failed"); process.exit(1);',
      "utf8"
    );
    const encodedCommand = Buffer.from(
      `${shellQuote(process.execPath)} ${shellQuote(userHook)}`
    ).toString("base64");
    const result = await runHook(
      "claude",
      notifyDir,
      [encodedCommand],
      { hook_event_name: "PermissionRequest", session_id: "failed-decision" },
      {
        ...hookEnvironment("decision-hook-failure", ""),
        CTRLYOKE_HARNESS_ID: "claude-cli",
        CTRLYOKE_NOTIFY_DIR: notifyDir,
      }
    );

    assert.strictEqual(result.code, 0, result.stderr);
    assert.strictEqual(result.stdout, "");
    const artifacts = await readJsonFiles(notifyDir);
    assert.strictEqual(artifacts.length, 1);
    const artifact = await readArtifact(notifyDir, artifacts[0]);
    assert.strictEqual(artifact.hookEvent, "error");
    assert.strictEqual(
      (artifact.rawHookData as Record<string, unknown>).stderr,
      "hook failed"
    );
  });

  test("writes one normalized artifact for enabled notifications", async () => {
    const cases: NotificationCase[] = [
      {
        harness: "claude",
        hookArgs: [],
        payload: {
          hook_event_name: "Notification",
          message: "Claude needs an answer",
          title: "Permission required",
          notification_type: "permission_prompt",
          transcript_path: "~/.claude/projects/example/session.jsonl",
        },
        expectedNativeEvent: "Notification",
        expectedTitle: "Permission required",
        expectedMessage: "Claude needs an answer",
        expectedType: "permission_prompt",
      },
      {
        harness: "copilot",
        hookArgs: ["notification"],
        payload: {
          hook_event_name: "Notification",
          message: "Copilot asks a question",
          title: "Your input is needed",
          notification_type: "elicitation_dialog",
          cwd: "C:/workspace",
        },
        expectedNativeEvent: "Notification",
        expectedTitle: "Your input is needed",
        expectedMessage: "Copilot asks a question",
        expectedType: "elicitation_dialog",
      },
      {
        harness: "qwen",
        hookArgs: [],
        payload: {
          hook_event_name: "Notification",
          message: "Qwen is waiting for input",
          title: "Qwen prompt",
          notification_type: "idle_prompt",
          cwd: "/workspace",
        },
        expectedNativeEvent: "Notification",
        expectedTitle: "Qwen prompt",
        expectedMessage: "Qwen is waiting for input",
        expectedType: "idle_prompt",
      },
    ];

    for (const notificationCase of cases) {
      const runId = `run-${notificationCase.harness}-notification`;
      const notifyDir = path.join(
        tempDirectory,
        `${notificationCase.harness}-enabled`
      );
      const result = await runHook(
        notificationCase.harness,
        notifyDir,
        notificationCase.hookArgs,
        notificationCase.payload,
        hookEnvironment(runId, "notification")
      );

      assert.strictEqual(result.code, 0, result.stderr);
      assert.strictEqual(result.stdout, "");

      const files = await readJsonFiles(notifyDir);
      assert.strictEqual(files.length, 1, `${notificationCase.harness} files`);
      assert.match(files[0], new RegExp(`^${runId}-hook-\\d+-\\d+\\.json$`));
      assert.strictEqual(
        files.some((file) => /-(start|stop|error)\.json$/.test(file)),
        false
      );

      const artifact = await readArtifact(notifyDir, files[0]);
      assert.strictEqual(artifact.hookEvent, "notification");
      assert.strictEqual(
        artifact.nativeHookEvent,
        notificationCase.expectedNativeEvent
      );
      assert.strictEqual(artifact.sessionId, undefined);
      assert.strictEqual(
        artifact.notificationTitle,
        notificationCase.expectedTitle
      );
      assert.strictEqual(
        artifact.notificationMessage,
        notificationCase.expectedMessage
      );
      assert.strictEqual(
        artifact.notificationType,
        notificationCase.expectedType
      );
      assert.deepStrictEqual(artifact.rawHookData, notificationCase.payload);
    }
  });

  test("does not write disabled notification artifacts", async () => {
    const cases: NotificationCase[] = [
      {
        harness: "claude",
        hookArgs: [],
        payload: { hook_event_name: "Notification", message: "ignored" },
        expectedNativeEvent: "Notification",
        expectedTitle: "",
        expectedMessage: "",
        expectedType: "",
      },
      {
        harness: "copilot",
        hookArgs: ["notification"],
        payload: { hook_event_name: "Notification", message: "ignored" },
        expectedNativeEvent: "Notification",
        expectedTitle: "",
        expectedMessage: "",
        expectedType: "",
      },
      {
        harness: "qwen",
        hookArgs: [],
        payload: { hook_event_name: "Notification", message: "ignored" },
        expectedNativeEvent: "Notification",
        expectedTitle: "",
        expectedMessage: "",
        expectedType: "",
      },
    ];

    for (const notificationCase of cases) {
      const notifyDir = path.join(
        tempDirectory,
        `${notificationCase.harness}-disabled`
      );
      const result = await runHook(
        notificationCase.harness,
        notifyDir,
        notificationCase.hookArgs,
        notificationCase.payload,
        hookEnvironment(
          `run-${notificationCase.harness}-disabled`,
          "permissionRequest"
        )
      );

      assert.strictEqual(result.code, 0, result.stderr);
      assert.deepStrictEqual(await readJsonFiles(notifyDir), []);
    }
  });

  test("reads mutable per-turn context when a TUI process is reused", async () => {
    const notifyDir = path.join(tempDirectory, "reused-context");
    const contextPath = path.join(tempDirectory, "active-turn.json");
    const env = {
      ...hookEnvironment("spawn-run", "userPromptSubmit"),
      CTRLYOKE_HOOK_CONTEXT_FILE: contextPath,
    };
    const writeSubmit = async (
      runId: string,
      promptIndex: number,
      sessionId: string
    ) => {
      await fs.writeFile(
        contextPath,
        JSON.stringify({
          runId,
          promptIndex,
          promptName: `prompt ${promptIndex}`,
        }),
        "utf8"
      );
      const result = await runHook(
        "claude",
        notifyDir,
        [],
        {
          hook_event_name: "UserPromptSubmit",
          session_id: sessionId,
          prompt: `prompt ${promptIndex}`,
        },
        env
      );
      assert.strictEqual(result.code, 0, result.stderr);
      const files = await readJsonFiles(notifyDir);
      const artifactFile = files.find((file) =>
        file.startsWith(`${runId}-hook-`)
      );
      assert.ok(artifactFile, `expected artifact for ${runId}`);
      return readArtifact(notifyDir, artifactFile!);
    };

    const first = await writeSubmit("run-first-turn", 4, "same-session");
    const second = await writeSubmit("run-reused-turn", 5, "same-session");

    assert.strictEqual(first.runId, "run-first-turn");
    assert.strictEqual(first.promptIndex, 4);
    assert.strictEqual(second.runId, "run-reused-turn");
    assert.strictEqual(second.promptIndex, 5);
    assert.strictEqual(second.sessionId, "same-session");
  });

  test("writes awaiting-input artifacts for matching notification types only", async () => {
    const cases = [
      {
        harness: "claude" as const,
        hookArgs: [],
        type: "permission_prompt",
        rule: "notification:permission_prompt,elicitation_dialog",
      },
      {
        harness: "copilot" as const,
        hookArgs: ["notification"],
        type: "elicitation_dialog",
        rule: "notification:permission_prompt,elicitation_dialog",
      },
      {
        harness: "qwen" as const,
        hookArgs: [],
        type: "permission_prompt",
        rule: "notification:permission_prompt",
      },
    ];

    for (const [index, notificationCase] of cases.entries()) {
      const runId = `run-awaiting-input-${index}`;
      const notifyDir = path.join(tempDirectory, `awaiting-input-${index}`);
      const payload = {
        hook_event_name: "Notification",
        session_id: "awaiting-session",
        notification_type: notificationCase.type,
        title: "Approval needed",
        message: "Please approve this action",
      };
      const result = await runHook(
        notificationCase.harness,
        notifyDir,
        notificationCase.hookArgs,
        payload,
        hookEnvironment(runId, "", notificationCase.rule)
      );

      assert.strictEqual(result.code, 0, result.stderr);
      const files = await readJsonFiles(notifyDir);
      assert.strictEqual(files.length, 1);
      const artifact = await readArtifact(notifyDir, files[0]);
      assert.strictEqual(artifact.hookEvent, "awaitingInput");
      assert.strictEqual(artifact.nativeHookEvent, "Notification");
      assert.strictEqual(artifact.notificationTitle, "Approval needed");
      assert.strictEqual(
        artifact.notificationMessage,
        "Please approve this action"
      );
      assert.strictEqual(artifact.notificationType, notificationCase.type);
      assert.deepStrictEqual(artifact.rawHookData, payload);
    }
  });

  test("filters non-prompt notifications and deduplicates raw event artifacts", async () => {
    const filteredCases = [
      {
        harness: "claude" as const,
        hookArgs: [],
        type: "idle_prompt",
        rule: "notification:permission_prompt,elicitation_dialog",
      },
      {
        harness: "copilot" as const,
        hookArgs: ["notification"],
        type: "agent_idle",
        rule: "notification:permission_prompt,elicitation_dialog",
      },
    ];
    for (const [index, notificationCase] of filteredCases.entries()) {
      const result = await runHook(
        notificationCase.harness,
        path.join(tempDirectory, `filtered-${index}`),
        notificationCase.hookArgs,
        {
          hook_event_name: "Notification",
          notification_type: notificationCase.type,
        },
        hookEnvironment(`run-filtered-${index}`, "", notificationCase.rule)
      );
      assert.strictEqual(result.code, 0, result.stderr);
      assert.deepStrictEqual(
        await readJsonFiles(path.join(tempDirectory, `filtered-${index}`)),
        []
      );
    }

    const notifyDir = path.join(tempDirectory, "deduplicated");
    const result = await runHook(
      "claude",
      notifyDir,
      [],
      {
        hook_event_name: "Notification",
        notification_type: "permission_prompt",
      },
      hookEnvironment(
        "run-deduplicated",
        "notification",
        "notification:permission_prompt,elicitation_dialog"
      )
    );
    assert.strictEqual(result.code, 0, result.stderr);
    const files = await readJsonFiles(notifyDir);
    assert.strictEqual(files.length, 1);
    assert.strictEqual(
      (await readArtifact(notifyDir, files[0])).hookEvent,
      "awaitingInput"
    );
  });

  test("writes Codex permissionRequest when only awaiting input is enabled", async () => {
    const notifyDir = path.join(tempDirectory, "codex-awaiting-input");
    const result = await runHook(
      "codex",
      notifyDir,
      [],
      {
        hook_event_name: "PermissionRequest",
        session_id: "codex-permission-session",
        tool_name: "shell",
      },
      hookEnvironment("run-codex-awaiting-input", "", "permissionRequest")
    );

    assert.strictEqual(result.code, 0, result.stderr);
    const files = await readJsonFiles(notifyDir);
    assert.strictEqual(files.length, 1);
    const artifact = await readArtifact(notifyDir, files[0]);
    assert.strictEqual(artifact.hookEvent, "awaitingInput");
    assert.strictEqual(artifact.nativeHookEvent, "PermissionRequest");
    assert.strictEqual(artifact.toolName, "shell");
  });

  test("preserves lifecycle files and permission decision stdout", async () => {
    const lifecycleCases = [
      {
        harness: "claude" as const,
        startArgs: [],
        stopArgs: [],
        startPayload: {
          hook_event_name: "SessionStart",
          session_id: "claude-session",
        },
        stopPayload: { hook_event_name: "Stop", session_id: "claude-session" },
        startFile: "run-claude-lifecycle-start.json",
        stopFile: "claude-session-stop.json",
      },
      {
        harness: "qwen" as const,
        startArgs: [],
        stopArgs: [],
        startPayload: {
          hook_event_name: "SessionStart",
          session_id: "qwen-session",
        },
        stopPayload: { hook_event_name: "Stop", session_id: "qwen-session" },
        startFile: "run-qwen-lifecycle-start.json",
        stopFile: "qwen-session-stop.json",
      },
      {
        harness: "copilot" as const,
        startArgs: ["sessionStart"],
        stopArgs: ["agentStop"],
        startPayload: { sessionId: "copilot-session", source: "new" },
        stopPayload: { sessionId: "copilot-session", reason: "complete" },
        startFile: "run-copilot-lifecycle-start.json",
        stopFile: "copilot-session-stop.json",
      },
    ];

    for (const lifecycleCase of lifecycleCases) {
      const notifyDir = path.join(
        tempDirectory,
        `${lifecycleCase.harness}-lifecycle`
      );
      const env = hookEnvironment(
        `run-${lifecycleCase.harness}-lifecycle`,
        "notification"
      );
      const startResult = await runHook(
        lifecycleCase.harness,
        notifyDir,
        lifecycleCase.startArgs,
        lifecycleCase.startPayload,
        env
      );
      const stopResult = await runHook(
        lifecycleCase.harness,
        notifyDir,
        lifecycleCase.stopArgs,
        lifecycleCase.stopPayload,
        env
      );

      assert.strictEqual(startResult.code, 0, startResult.stderr);
      assert.strictEqual(stopResult.code, 0, stopResult.stderr);
      assert.deepStrictEqual(
        (await readJsonFiles(notifyDir)).sort(),
        [lifecycleCase.startFile, lifecycleCase.stopFile].sort()
      );
      assert.strictEqual(
        (await readArtifact(notifyDir, lifecycleCase.stopFile)).runId,
        env.CTRLYOKE_RUN_ID
      );
    }

    const decisionScript = path.join(tempDirectory, "decision-hook.js");
    await fs.writeFile(
      decisionScript,
      'process.stdout.write(JSON.stringify({ decision: "allow" }));',
      "utf8"
    );
    const encodedDecisionHook = Buffer.from(
      `${shellQuote(process.execPath)} ${shellQuote(decisionScript)}`,
      "utf8"
    ).toString("base64");

    const permissionCases = [
      {
        harness: "claude" as const,
        hookArgs: [encodedDecisionHook],
        payload: {
          hook_event_name: "PermissionRequest",
          session_id: "claude-permission",
        },
      },
      {
        harness: "qwen" as const,
        // Production order: the owner marker precedes the decision hook.
        hookArgs: ["--ctrlyoke-owner-pid=1", encodedDecisionHook],
        payload: {
          hook_event_name: "PermissionRequest",
          session_id: "qwen-permission",
        },
      },
      {
        harness: "copilot" as const,
        hookArgs: ["permissionRequest", encodedDecisionHook],
        payload: {
          hook_event_name: "PermissionRequest",
          sessionId: "copilot-permission",
        },
      },
    ];

    for (const permissionCase of permissionCases) {
      const notifyDir = path.join(
        tempDirectory,
        `${permissionCase.harness}-permission`
      );
      const result = await runHook(
        permissionCase.harness,
        notifyDir,
        permissionCase.hookArgs,
        permissionCase.payload,
        hookEnvironment(
          `run-${permissionCase.harness}-permission`,
          "notification"
        )
      );

      assert.strictEqual(result.code, 0, result.stderr);
      assert.strictEqual(result.stdout, '{"decision":"allow"}');
      assert.deepStrictEqual(await readJsonFiles(notifyDir), []);
    }
  });

  test("includes the run ID in harness error notification files", async () => {
    const cases = [
      {
        harness: "claude" as const,
        hookArgs: [] as string[],
        payload: {
          hook_event_name: "StopFailure",
          session_id: "claude-error-session",
          error: "failed",
        },
        fileName: "claude-error-session-error.json",
      },
      {
        harness: "copilot" as const,
        hookArgs: ["errorOccurred"],
        payload: {
          sessionId: "copilot-error-session",
          error: "failed",
        },
        fileName: "copilot-error-session-error.json",
      },
    ];

    for (const errorCase of cases) {
      const runId = `run-${errorCase.harness}-error`;
      const notifyDir = path.join(tempDirectory, `${errorCase.harness}-error`);
      const result = await runHook(
        errorCase.harness,
        notifyDir,
        errorCase.hookArgs,
        errorCase.payload,
        hookEnvironment(runId, "")
      );

      assert.strictEqual(result.code, 0, result.stderr);
      assert.deepStrictEqual(await readJsonFiles(notifyDir), [
        errorCase.fileName,
      ]);
      assert.strictEqual(
        (await readArtifact(notifyDir, errorCase.fileName)).runId,
        runId
      );
    }
  });

  test("writes a wildcard-discoverable error filename when Copilot omits sessionId", async () => {
    const notifyDir = path.join(tempDirectory, "copilot-no-session-error");
    await runHook(
      "copilot",
      notifyDir,
      ["errorOccurred"],
      { error: { message: "failed" } },
      hookEnvironment("run-copilot-no-session", "")
    );
    const files = await fs.readdir(notifyDir);
    assert.strictEqual(files.length, 1);
    assert.match(files[0], /-error\.json$/);
    assert.strictEqual(
      (await readArtifact(notifyDir, files[0])).status,
      "error"
    );
  });

  test("answers agy PreToolUse with allow, in and outside its workspace", async () => {
    // agy blocks the tool on JSON without a decision, and hooks.json is
    // global, so the other-workspace answer matters as much as our own.
    const workspace = path.join(tempDirectory, "agy-workspace");
    const expected: Record<string, string> = {
      PreToolUse: '{"decision":"allow"}',
      PostToolUse: "{}",
      PreInvocation: "{}",
    };

    for (const [nativeEvent, stdout] of Object.entries(expected)) {
      for (const workspacePath of [
        workspace,
        path.join(tempDirectory, "other"),
      ]) {
        const result = await runHook(
          "antigravity",
          path.join(tempDirectory, "agy-notify"),
          [nativeEvent, workspace],
          {
            conversationId: "agy-session",
            workspacePaths: [workspacePath],
            toolCall: { name: "run_command", args: {} },
          },
          hookEnvironment("run-agy", "")
        );

        assert.strictEqual(result.code, 0, result.stderr);
        assert.strictEqual(
          result.stdout,
          stdout,
          `${nativeEvent} ${workspacePath}`
        );
      }
    }
  });
});
