import * as assert from "assert";
import * as os from "os";
import * as path from "path";
import { PATH_CONSTANTS } from "../../utils/ConfigurationUtils";
import { setup, suite, teardown, test } from "mocha";
import { AntigravityHarnessAdapter } from "../../core/harness/antigravity/AntigravityHarnessAdapter";
import { ClaudeHarnessAdapter } from "../../core/harness/claude/ClaudeHarnessAdapter";
import { PosixClaudeHarnessAdapter } from "../helpers/posixClaudeHarnessAdapter";
import { CodexHarnessAdapter } from "../../core/harness/codex/CodexHarnessAdapter";
import { CopilotHarnessAdapter } from "../../core/harness/copilot/CopilotHarnessAdapter";
import type { ModelReasoningEffortLookup } from "../../types/CapabilitiesTypes";
import { ClaudeReasoningEffortMapper } from "../../core/harness/claude/ClaudeReasoningEffortMapper";
import { CopilotReasoningEffortMapper } from "../../core/harness/copilot/CopilotReasoningEffortMapper";
import { setOpenCodeVersionProbe } from "../../core/harness/opencode/OpenCodeVersion";
import { OPENCODE_RESUME_PROMPT_ENV } from "../../core/harness/opencode/OpenCodeProtocolConstants";
import { OpenCodeHarnessAdapter } from "../../core/harness/opencode/OpenCodeHarnessAdapter";
import { QwenHarnessAdapter } from "../../core/harness/qwen/QwenHarnessAdapter";
import { CliExecutionSession } from "../../core/harness/shared/CliExecutionSession";
import { ExecutionPlanBuilder } from "../../core/harness/shared/ExecutionPlanBuilder";
import { resolveHookNotificationPlan } from "../../core/harness/shared/HookNotificationPlan";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../../types/CtrlYokeSettings";
import {
  EFFECTIVE_SANDBOX_KINDS,
  EXECUTION_MODES,
  HARNESS_IDS,
} from "../../types/DashboardConstants";
import type { ResolvedProperties } from "../../utils/SettingsPropertyResolver";
import type { PreparedMutation } from "../../core/harness/shared/interfaces/PreparedMutation";
import { removeTempDir } from "../helpers/tempWorkspace";
import { useFakeUserHome } from "../helpers/fakeUserHome";
import type { PromptFile } from "../../types/CtrlYokeTypes";
import { COMPATIBILITY_DIAGNOSTIC_CODES } from "../../types/CompatibilityTypes";

const fsPromises = require("fs/promises") as typeof import("fs/promises");

const resolvedProperties: ResolvedProperties = {
  harness: HARNESS_IDS.CLAUDE_CLI,
  model: "model-x",
  executionMode: "interactive",
  resumeSession: false,
  mcpServers: null,
  hooks: null,
  toolPermissions: null,
};

const providers = [
  [HARNESS_IDS.COPILOT_CLI, () => new CopilotHarnessAdapter()],
  [HARNESS_IDS.CLAUDE_CLI, () => new ClaudeHarnessAdapter()],
  [HARNESS_IDS.CODEX_CLI, () => new CodexHarnessAdapter()],
  [HARNESS_IDS.OPENCODE_CLI, () => new OpenCodeHarnessAdapter()],
  [HARNESS_IDS.QWEN_CLI, () => new QwenHarnessAdapter()],
  [HARNESS_IDS.ANTIGRAVITY_CLI, () => new AntigravityHarnessAdapter()],
] as const;

type MutableFsPromises = Pick<
  typeof fsPromises,
  "writeFile" | "mkdir" | "copyFile"
>;
const mutableFsPromises = fsPromises as unknown as MutableFsPromises;

/** Records each level its mapper is asked to prepare. */
class SpyClaudeEffortMapper extends ClaudeReasoningEffortMapper {
  readonly levels: string[] = [];
  override prepare(level: string) {
    this.levels.push(level);
    return super.prepare(level);
  }
}

class SpyClaudeAdapter extends ClaudeHarnessAdapter {
  override readonly reasoningEffortMapper = new SpyClaudeEffortMapper();
}

class SpyCopilotEffortMapper extends CopilotReasoningEffortMapper {
  readonly levels: string[] = [];
  override prepare(level: string) {
    this.levels.push(level);
    return super.prepare(level);
  }
}

class SpyCopilotAdapter extends CopilotHarnessAdapter {
  override readonly reasoningEffortMapper = new SpyCopilotEffortMapper();
}

function createSession(
  executionMode: "interactive" | "headless",
  properties: ResolvedProperties = resolvedProperties,
  workflowFile?: PromptFile
): CliExecutionSession {
  return new CliExecutionSession({
    prompt: { prompt: "prompt text" },
    resolvedProperties: { ...properties, executionMode },
    workflowContext: {
      promptIndex: 0,
      allPrompts: [],
      resolvedProperties: { ...properties, executionMode },
      ...(workflowFile ? { workflowFile } : {}),
    },
  });
}

function createBuilder(
  provider: ReturnType<(typeof providers)[number][1]>,
  workspaceRoot?: string
): ExecutionPlanBuilder {
  return new ExecutionPlanBuilder({
    provider,
    getWorkspaceRoot: () => workspaceRoot,
    getWorkspaceRoots: () => (workspaceRoot ? [workspaceRoot] : []),
    getExtensionPath: () => "extension",
    getExecutionMode: () => "interactive",
    getInstallHookNotificationEvents: () => [],
    resolveCliCommand: async (command, args) => ({
      command,
      args: [...args],
      displayCommand: [command, ...args].join(" "),
      launcherKind: "direct",
    }),
  });
}

suite("ExecutionPlanBuilder", () => {
  let fakeHome: string;
  let restoreHome: () => void;

  setup(async () => {
    fakeHome = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "cy-plan-home-")
    );
    restoreHome = useFakeUserHome(fakeHome);
  });

  teardown(async () => {
    restoreHome();
    await removeTempDir(fakeHome);
  });

  test("merges Claude sandbox settings into its single hook settings file in both modes", async () => {
    const provider = new PosixClaudeHarnessAdapter();
    provider.getVersion = async () => "2.1.316";
    const properties: ResolvedProperties = {
      ...resolvedProperties,
      sandbox: true,
      hooks: null,
    };
    const workspaceRoot = path.join(os.tmpdir(), "claude-sandbox-plan");

    for (const mode of ["interactive", "headless"] as const) {
      const plan = await createBuilder(provider, workspaceRoot).plan(
        createSession(mode, properties)
      );
      const settingsMutation = plan.mutations.find(
        (mutation) =>
          mutation.description?.includes("Claude") &&
          mutation.description?.includes("hook settings")
      );
      assert.ok(settingsMutation?.intendedContent);
      const settings = JSON.parse(settingsMutation.intendedContent) as {
        sandbox?: { enabled?: boolean; filesystem?: { allowWrite?: string[] } };
      };
      assert.strictEqual(settings.sandbox?.enabled, true, mode);
      assert.ok(
        settings.sandbox?.filesystem?.allowWrite?.includes(workspaceRoot)
      );
      assert.strictEqual(
        plan.cliArgs.filter((arg) => arg === "--settings").length,
        1,
        mode
      );
    }
  });

  test("refuses a Claude sandbox that additionalArgs --settings would replace", async () => {
    const provider = new PosixClaudeHarnessAdapter();
    provider.getVersion = async () => "2.1.317";
    const properties: ResolvedProperties = {
      ...resolvedProperties,
      sandbox: true,
      additionalArgs: "--settings=user.json",
    };
    const workspaceRoot = path.join(os.tmpdir(), "claude-sandbox-plan");
    await assert.rejects(
      createBuilder(provider, workspaceRoot).plan(
        createSession("headless", properties)
      ),
      /additionalArgs passes its own --settings/
    );
  });

  test("refuses a Claude sandbox with no workspace to write its settings to", async () => {
    const provider = new PosixClaudeHarnessAdapter();
    provider.getVersion = async () => "2.1.317";
    await assert.rejects(
      createBuilder(provider).plan(
        createSession("headless", { ...resolvedProperties, sandbox: true })
      ),
      /sandboxing needs a workspace folder/
    );
  });

  test("refuses an authored sandbox on a harness that can't sandbox, but only warns for defaults.sandbox", async () => {
    const unsupported = [
      HARNESS_IDS.COPILOT_CLI,
      HARNESS_IDS.QWEN_CLI,
      HARNESS_IDS.OPENCODE_CLI,
      HARNESS_IDS.ANTIGRAVITY_CLI,
    ];
    for (const [harnessId, create] of providers) {
      if (!(unsupported as readonly string[]).includes(harnessId)) continue;
      const provider = create();
      const properties: ResolvedProperties = {
        ...resolvedProperties,
        harness: harnessId,
        sandbox: true,
      };
      // No workflow file: the request is treated as authored (fail closed).
      await assert.rejects(
        createBuilder(provider).plan(createSession("headless", properties)),
        /can't sandbox commands/,
        harnessId
      );
      const preview = await createBuilder(provider).plan(
        createSession("headless", properties),
        { allowUnsupportedSandboxPreview: true }
      );
      // Dry Run must not call an uncontained step "Sandboxed".
      assert.strictEqual(
        preview.effectiveSandbox?.kind,
        EFFECTIVE_SANDBOX_KINDS.OFF,
        harnessId
      );

      // Neither the step nor the workflow wrote it: defaults.sandbox did.
      const inherited = await createBuilder(provider).plan(
        createSession("headless", properties, { steps: [] })
      );
      assert.ok(
        inherited.diagnostics.some(
          (item) =>
            item.code === COMPATIBILITY_DIAGNOSTIC_CODES.SANDBOX_DEFAULT_SKIPPED
        ),
        harnessId
      );
      assert.strictEqual(
        inherited.effectiveSandbox?.kind,
        EFFECTIVE_SANDBOX_KINDS.HARNESS,
        harnessId
      );
    }
  });

  test("applies the model's own reported effort levels", async () => {
    const modelReasoningEfforts: ModelReasoningEffortLookup = {
      [HARNESS_IDS.OPENCODE_CLI]: [
        {
          value: "opencode/deepseek-v4-pro",
          reasoningEfforts: ["high", "max"],
        },
      ],
      [HARNESS_IDS.CODEX_CLI]: [
        { value: "gpt-old", reasoningEfforts: ["low", "high"] },
      ],
    };
    await assert.rejects(
      createBuilder(new OpenCodeHarnessAdapter()).plan(
        createSession("headless", {
          ...resolvedProperties,
          harness: HARNESS_IDS.OPENCODE_CLI,
          model: "opencode/deepseek-v4-pro",
          reasoningEffort: "low",
        }),
        { modelReasoningEfforts }
      ),
      /doesn't accept the reasoning effort/
    );
    const plan = await createBuilder(new CodexHarnessAdapter()).plan(
      createSession("headless", {
        ...resolvedProperties,
        harness: HARNESS_IDS.CODEX_CLI,
        model: "gpt-old",
        reasoningEffort: "ultra",
      }),
      { modelReasoningEfforts }
    );
    assert.ok(
      plan.diagnostics.some(
        (item) =>
          item.code ===
          COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED
      )
    );
    assert.strictEqual(plan.reasoningEffort, undefined);
  });

  test("refuses an authored effort Antigravity and OpenCode don't list, but only warns for a defaults.reasoningEfforts level", async () => {
    for (const [harnessId, create] of providers) {
      const refuses =
        harnessId === HARNESS_IDS.ANTIGRAVITY_CLI ||
        harnessId === HARNESS_IDS.OPENCODE_CLI;
      const properties: ResolvedProperties = {
        ...resolvedProperties,
        harness: harnessId,
        reasoningEffort: "bogus",
      };
      // No workflow file: the level is treated as authored (fail closed).
      const authored = createBuilder(create()).plan(
        createSession("headless", properties)
      );
      if (refuses) {
        await assert.rejects(authored, /doesn't accept the reasoning effort/);
        // Dry Run reports the problem instead of throwing.
        const preview = await createBuilder(create()).plan(
          createSession("headless", properties),
          { allowUnsupportedSandboxPreview: true }
        );
        assert.ok(
          preview.diagnostics.some(
            (item) =>
              item.code ===
              COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED
          ),
          harnessId
        );
      } else {
        const plan = await authored;
        assert.ok(
          plan.diagnostics.some(
            (item) =>
              item.code ===
              COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED
          ),
          harnessId
        );
      }

      // Neither the step nor the workflow wrote it: defaults did.
      const inherited = await createBuilder(create()).plan(
        createSession("headless", properties, { steps: [] })
      );
      assert.ok(
        inherited.diagnostics.some(
          (item) =>
            item.code ===
            COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_DEFAULT_SKIPPED
        ),
        harnessId
      );
    }
  });

  test("passes Qwen's off switch as a flag and a process environment variable", async () => {
    const provider = new QwenHarnessAdapter();
    const plan = await createBuilder(provider).plan(
      createSession("headless", {
        ...resolvedProperties,
        harness: HARNESS_IDS.QWEN_CLI,
        sandbox: false,
      })
    );
    assert.ok(plan.cliArgs.includes("--sandbox=false"), plan.cliArgs.join(" "));
    const envMutation = plan.mutations.find(
      (mutation) => mutation.description === "Set sandbox process environment"
    );
    assert.ok(envMutation);
    let applied: Readonly<Record<string, string>> | undefined;
    provider.setSandboxSpawnEnv = (env) => {
      applied = env;
    };
    await envMutation.apply();
    assert.deepStrictEqual(applied, { QWEN_SANDBOX: "false" });

    // The next launch without Off clears it again.
    const none = await createBuilder(provider).plan(
      createSession("headless", {
        ...resolvedProperties,
        harness: HARNESS_IDS.QWEN_CLI,
        sandbox: null,
      })
    );
    assert.ok(!none.cliArgs.some((arg) => arg.startsWith("--sandbox")));
    await none.mutations
      .find(
        (mutation) => mutation.description === "Set sandbox process environment"
      )!
      .apply();
    assert.deepStrictEqual(applied, {});
  });

  test("turns Copilot's sandbox off with --no-sandbox and passes nothing for None", async () => {
    const plan = (sandbox: boolean | null) =>
      createBuilder(new CopilotHarnessAdapter()).plan(
        createSession("headless", {
          ...resolvedProperties,
          harness: HARNESS_IDS.COPILOT_CLI,
          sandbox,
        })
      );
    assert.ok((await plan(false)).cliArgs.includes("--no-sandbox"));
    assert.ok(!(await plan(null)).cliArgs.includes("--no-sandbox"));
  });

  test("uses a stable but step-specific env file for Qwen hooks", async () => {
    const workspaceRoot = "workspace";
    const properties: ResolvedProperties = {
      ...resolvedProperties,
      harness: HARNESS_IDS.QWEN_CLI,
      hooks: [
        {
          event: "stop",
          command: "echo hook",
          env: { TOKEN: "value" },
        },
      ],
    };
    const builder = createBuilder(new QwenHarnessAdapter(), workspaceRoot);
    const makeSession = (promptIndex: number) =>
      new CliExecutionSession({
        prompt: { prompt: "prompt text" },
        resolvedProperties: properties,
        workflowContext: {
          promptIndex,
          allPrompts: [],
          resolvedProperties: properties,
          workingFilePath: "workflow.yaml",
        },
      });

    const stepZero = await builder.plan(makeSession(0));
    const stepOne = await builder.plan(makeSession(1));
    const rerunStepZero = await builder.plan(makeSession(0));

    assert.notStrictEqual(
      stepZero.deferredHookEnvironmentFilePaths[0],
      stepOne.deferredHookEnvironmentFilePaths[0]
    );
    assert.strictEqual(
      stepZero.deferredHookEnvironmentFilePaths[0],
      rerunStepZero.deferredHookEnvironmentFilePaths[0]
    );
  });

  test("passes the resolved execution mode to image argument builders", async () => {
    const provider = new OpenCodeHarnessAdapter();
    const receivedModes: boolean[] = [];
    provider.buildImageAttachmentArgs = (_paths, isInteractive) => {
      receivedModes.push(isInteractive);
      return [];
    };

    for (const mode of ["interactive", "headless"] as const) {
      const session = createSession(mode);
      session.preparePrompt(
        "Describe shots/diagram.png",
        [],
        ["shots/diagram.png"]
      );
      await createBuilder(provider).plan(session);
    }

    assert.deepStrictEqual(receivedModes, [true, false]);
  });

  test("attaches the prepared prompt files through the provider", async () => {
    const provider = new OpenCodeHarnessAdapter();
    const received: { paths: readonly string[]; isInteractive: boolean }[] = [];
    provider.buildPromptFileAttachmentArgs = (paths, isInteractive) => {
      received.push({ paths: [...paths], isInteractive });
      return isInteractive ? [] : ["--attach-marker"];
    };

    const plans: string[][] = [];
    for (const mode of ["interactive", "headless"] as const) {
      const session = createSession(mode);
      session.preparePrompt("Follow the instructions in prompt.md", [
        "temp/a.agent.md",
        "temp/a.prompt.md",
      ]);
      session.addTempFilePath("temp/mcp-config.json");
      plans.push((await createBuilder(provider).plan(session)).cliArgs);
    }

    assert.deepStrictEqual(received, [
      { paths: ["temp/a.agent.md", "temp/a.prompt.md"], isInteractive: true },
      { paths: ["temp/a.agent.md", "temp/a.prompt.md"], isInteractive: false },
    ]);
    assert.ok(!plans[0].includes("--attach-marker"));
    assert.ok(plans[1].includes("--attach-marker"));
  });

  test("grants OpenCode the --add-dir directories through external_directory", async () => {
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "plan-opencode-external-")
    );
    try {
      const otherFolder = path.join(workspaceRoot, "..", "other-folder");
      const trustedRoot = path.join(workspaceRoot, "..", "trusted-root");
      const provider = new OpenCodeHarnessAdapter();
      const builder = new ExecutionPlanBuilder({
        provider,
        getWorkspaceRoot: () => workspaceRoot,
        getWorkspaceRoots: () => [workspaceRoot, otherFolder],
        getApprovedExternalRoots: () => [trustedRoot],
        getExtensionPath: () => "extension",
        getExecutionMode: () => "headless",
        getInstallHookNotificationEvents: () => [],
        resolveCliCommand: async (command, args) => ({
          command,
          args: [...args],
          displayCommand: [command, ...args].join(" "),
          launcherKind: "direct",
        }),
      });
      const plan = await builder.plan(createSession("headless"));
      assert.deepStrictEqual(plan.approvedExternalRoots, [trustedRoot]);
      const permissionMutation = plan.mutations.find(
        (mutation) =>
          mutation.description ===
          "Set OpenCode inline permission configuration"
      );
      assert.ok(permissionMutation);
      await permissionMutation.apply();

      const config = JSON.parse(
        provider.getHeadlessSpawnEnv().OPENCODE_CONFIG_CONTENT!
      );
      const slash = (dir: string) => path.resolve(dir).replace(/\\/g, "/");
      const granted = Object.keys(config.permission.external_directory).map(
        (pattern) => pattern.toLowerCase()
      );
      assert.deepStrictEqual(granted, [
        `${slash(otherFolder)}/*`.toLowerCase(),
        `${slash(trustedRoot)}/*`.toLowerCase(),
      ]);
    } finally {
      await fsPromises.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("omits OpenCode image flags interactively and keeps them headlessly", async () => {
    const provider = new OpenCodeHarnessAdapter();
    const plans = [];

    for (const mode of ["interactive", "headless"] as const) {
      const session = createSession(mode);
      session.preparePrompt(
        "Describe shots/diagram.png",
        [],
        ["shots/diagram.png"]
      );
      plans.push(await createBuilder(provider).plan(session));
    }

    assert.ok(!plans[0].cliArgs.includes("--file"));
    // The headless prompt is piped on stdin, so it is not an argument.
    assert.ok(!plans[1].cliArgs.includes("Describe shots/diagram.png"));
    const imageFlagIndex = plans[1].cliArgs.indexOf("--file");
    assert.deepStrictEqual(plans[1].cliArgs.slice(imageFlagIndex), [
      "--file",
      "shots/diagram.png",
    ]);
  });

  test("places legacy Codex image flags after the headless stdin prompt", async () => {
    const session = createSession("headless");
    session.preparePrompt(
      "Describe shots/diagram.png",
      [],
      ["shots/diagram.png"]
    );
    const provider = new CodexHarnessAdapter(undefined, {
      getVersion: async () => "0.145.9",
    });
    const plan = await createBuilder(provider).plan(session);
    // Legacy Codex reads the prompt from stdin; `-` holds its positional slot,
    // so the greedy `--image` values must still follow it.
    const promptIndex = plan.cliArgs.indexOf("-");
    const imageFlagIndex = plan.cliArgs.indexOf("--image");

    assert.ok(promptIndex >= 0 && promptIndex < imageFlagIndex);
    assert.deepStrictEqual(plan.cliArgs.slice(imageFlagIndex), [
      "--image",
      "shots/diagram.png",
    ]);
  });

  test("normalizes MCP deny rules only for Claude", async () => {
    const properties: ResolvedProperties = {
      ...resolvedProperties,
      harness: HARNESS_IDS.CLAUDE_CLI,
      mcpServers: [
        {
          id: "io.github.upstash/context7",
          deniedTools: ["resolve-library-id"],
        },
      ],
      toolPermissions: { mode: "custom", allowedTools: [], deniedTools: [] },
    };
    const session = createSession("headless", properties);
    const plan = await createBuilder(new ClaudeHarnessAdapter()).plan(session);

    assert.deepStrictEqual(plan.effectiveToolPermissions?.deniedTools, [
      "mcp__io_github_upstash_context7__resolve-library-id",
    ]);
  });

  for (const [harnessId, createProvider] of providers) {
    for (const executionMode of ["interactive", "headless"] as const) {
      test(`${harnessId} ${executionMode} plan matches real execution argv`, async () => {
        const provider = createProvider();
        const session = createSession(executionMode);
        const plan = await createBuilder(provider).plan(session);
        // The real launch below runs Qwen's model check against Qwen's
        // settings; an empty home keeps the developer's ~/.qwen out of it.
        const emptyQwenHome = await fsPromises.mkdtemp(
          path.join(os.tmpdir(), "ctrlyoke-empty-qwen-home-")
        );
        const realQwenHome = process.env.QWEN_HOME;
        process.env.QWEN_HOME = emptyQwenHome;
        let baseArgs: string[];
        try {
          baseArgs = await provider.buildCliArgs(
            session.prompt,
            executionMode === EXECUTION_MODES.INTERACTIVE,
            "extension",
            undefined,
            undefined,
            session.workflowContext,
            []
          );
        } finally {
          if (realQwenHome === undefined) delete process.env.QWEN_HOME;
          else process.env.QWEN_HOME = realQwenHome;
          await fsPromises.rm(emptyQwenHome, { recursive: true, force: true });
        }
        const realArgs =
          executionMode === EXECUTION_MODES.INTERACTIVE
            ? provider.buildInteractiveArgs(baseArgs, session.promptArgument)
            : provider.buildHeadlessArgs(baseArgs, session.promptArgument);

        // Each agy launch, including this preview, gets its own log file name.
        const withoutLaunchId = (args: readonly string[]) =>
          args.map((arg) =>
            path.basename(arg).startsWith(PATH_CONSTANTS.ANTIGRAVITY_LOG_PREFIX)
              ? path.join(
                  path.dirname(arg),
                  PATH_CONSTANTS.ANTIGRAVITY_LOG_PREFIX
                )
              : arg
          );
        const expected = withoutLaunchId(realArgs);
        assert.deepStrictEqual(withoutLaunchId(plan.cliArgs), expected);
        assert.deepStrictEqual(withoutLaunchId(plan.args), expected);
        assert.strictEqual(plan.resolvedCommand.command, provider.config.name);
      });
    }
  }

  test("planning does not spawn, write files, or mutate the execution session", async () => {
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-execution-plan-")
    );
    const originalWriteFile = fsPromises.writeFile;
    const originalMkdir = fsPromises.mkdir;
    const originalCopyFile = fsPromises.copyFile;
    let writeCount = 0;
    let mkdirCount = 0;
    let copyCount = 0;

    mutableFsPromises.writeFile = (async (...args) => {
      writeCount += 1;
      return originalWriteFile(...args);
    }) as typeof fsPromises.writeFile;
    mutableFsPromises.mkdir = (async (...args) => {
      mkdirCount += 1;
      return originalMkdir(...args);
    }) as typeof fsPromises.mkdir;
    mutableFsPromises.copyFile = (async (...args) => {
      copyCount += 1;
      return originalCopyFile(...args);
    }) as typeof fsPromises.copyFile;

    try {
      const properties: ResolvedProperties = {
        ...resolvedProperties,
        mcpServers: ["ctrlyoke"],
        hooks: [{ event: "stop", command: "node stop.js" }],
      };
      for (const [, createProvider] of providers) {
        const session = createSession("headless", properties);
        const before = session.toSnapshot();
        await createBuilder(createProvider(), workspaceRoot).plan(session);
        assert.deepStrictEqual(session.toSnapshot(), before);
      }
      assert.strictEqual(writeCount, 0);
      assert.strictEqual(mkdirCount, 0);
      assert.strictEqual(copyCount, 0);
    } finally {
      mutableFsPromises.writeFile = originalWriteFile;
      mutableFsPromises.mkdir = originalMkdir;
      mutableFsPromises.copyFile = originalCopyFile;
      await fsPromises.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("hooks:null suppresses inherited custom hooks and hook notifications", async () => {
    const provider = new ClaudeHarnessAdapter();
    let capturedUserHooks: unknown;
    let capturedEvents: unknown;
    Object.defineProperty(provider, "planNotificationHookArgs", {
      value: async (
        _extensionPath: string,
        _workspaceRoot: string,
        _promptIndex: number,
        _workingFilePath: string | undefined,
        userHooks: unknown,
        events: unknown
      ) => {
        capturedUserHooks = userHooks;
        capturedEvents = events;
        return { cliArgs: [], mutations: [], diagnostics: [] };
      },
    });
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-execution-plan-hooks-null-")
    );

    try {
      const session = createSession("interactive", {
        ...resolvedProperties,
        hooks: null,
      });
      const plan = await new ExecutionPlanBuilder({
        provider,
        getWorkspaceRoot: () => workspaceRoot,
        getWorkspaceRoots: () => [workspaceRoot],
        getExtensionPath: () => "extension",
        getExecutionMode: () => "interactive",
        getInstallHookNotificationEvents: (hooksDisabled) =>
          hooksDisabled ? [] : ["notification"],
      }).plan(session);

      assert.ok(plan);
      assert.strictEqual(capturedUserHooks, undefined);
      assert.deepStrictEqual(capturedEvents, []);
    } finally {
      await fsPromises.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("forwards an install-only notification source to the provider", async () => {
    const provider = new CodexHarnessAdapter();
    let capturedEvents: unknown;
    Object.defineProperty(provider, "planNotificationHookArgs", {
      value: async (
        _extensionPath: string,
        _workspaceRoot: string,
        _promptIndex: number,
        _workingFilePath: string | undefined,
        _userHooks: unknown,
        events: unknown
      ) => {
        capturedEvents = events;
        return { cliArgs: [], mutations: [], diagnostics: [] };
      },
    });
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-execution-plan-notification-source-")
    );
    const settings = {
      ...CTRLYOKE_SETTINGS_DEFAULTS.notifications,
      events: {
        ...CTRLYOKE_SETTINGS_DEFAULTS.notifications.events,
        hookEvents: {
          ...CTRLYOKE_SETTINGS_DEFAULTS.notifications.events.hookEvents,
          permissionRequest: false,
        },
      },
    };
    const plan = resolveHookNotificationPlan(HARNESS_IDS.CODEX_CLI, settings);

    try {
      await new ExecutionPlanBuilder({
        provider,
        getWorkspaceRoot: () => workspaceRoot,
        getWorkspaceRoots: () => [workspaceRoot],
        getExtensionPath: () => "extension",
        getExecutionMode: () => "interactive",
        getInstallHookNotificationEvents: (hooksDisabled) =>
          resolveHookNotificationPlan(HARNESS_IDS.CODEX_CLI, settings, {
            hooksDisabled,
          }).installEvents,
      }).plan(
        createSession("interactive", {
          ...resolvedProperties,
          harness: HARNESS_IDS.CODEX_CLI,
          hooks: [],
        })
      );

      assert.deepStrictEqual(plan.emitRawEvents, []);
      assert.deepStrictEqual(plan.installEvents, [
        "preToolUse",
        "postToolUse",
        "userPromptSubmit",
        "permissionRequest",
      ]);
      assert.deepStrictEqual(plan.busyEvents, [
        "preToolUse",
        "postToolUse",
        "userPromptSubmit",
      ]);
      assert.deepStrictEqual(capturedEvents, plan.installEvents);
    } finally {
      await fsPromises.rm(workspaceRoot, { recursive: true, force: true });
    }
  });
  suite("reasoning effort", () => {
    const EFFORT_FLAGS = {
      [HARNESS_IDS.CLAUDE_CLI]: "--effort",
      [HARNESS_IDS.COPILOT_CLI]: "--reasoning-effort",
    } as const;
    const spied = [
      [HARNESS_IDS.CLAUDE_CLI, () => new SpyClaudeAdapter()],
      [HARNESS_IDS.COPILOT_CLI, () => new SpyCopilotAdapter()],
    ] as const;

    function effortArgs(args: string[], flag: string): string[] {
      return args.flatMap((arg, index) =>
        arg === flag ? [args[index + 1]] : []
      );
    }

    for (const [harnessId, create] of spied) {
      const flag = EFFORT_FLAGS[harnessId];
      const props = (
        extra: Partial<ResolvedProperties>
      ): ResolvedProperties => ({
        ...resolvedProperties,
        harness: harnessId,
        ...extra,
      });

      for (const mode of ["interactive", "headless"] as const) {
        test(`${harnessId} ${mode}: sends the level once, before additionalArgs`, async () => {
          const provider = create();
          const plan = await createBuilder(provider).plan(
            createSession(
              mode,
              props({
                reasoningEffort: "high",
                additionalArgs: "--max-turns 5",
              })
            )
          );
          assert.deepStrictEqual(effortArgs(plan.cliArgs, flag), ["high"]);
          assert.ok(
            plan.cliArgs.indexOf(flag) < plan.cliArgs.indexOf("--max-turns"),
            plan.cliArgs.join(" ")
          );
          assert.strictEqual(plan.reasoningEffort?.level, "high");
          assert.deepStrictEqual(provider.reasoningEffortMapper.levels, [
            "high",
          ]);
        });
      }

      for (const level of [undefined, null, ""] as const) {
        test(`${harnessId}: ${JSON.stringify(level)} sends nothing and never calls the mapper`, async () => {
          const provider = create();
          const plan = await createBuilder(provider).plan(
            createSession(
              "headless",
              props({ reasoningEffort: level, additionalArgs: "--max-turns 5" })
            )
          );
          assert.ok(!plan.cliArgs.includes(flag), plan.cliArgs.join(" "));
          assert.strictEqual(plan.reasoningEffort, undefined);
          assert.deepStrictEqual(provider.reasoningEffortMapper.levels, []);
        });
      }

      test(`${harnessId}: a level the harness doesn't list warns and sends nothing`, async () => {
        const provider = create();
        const plan = await createBuilder(provider).plan(
          createSession("headless", props({ reasoningEffort: "bogus" }))
        );
        assert.ok(!plan.cliArgs.includes(flag));
        assert.deepStrictEqual(provider.reasoningEffortMapper.levels, []);
        assert.ok(
          plan.diagnostics.some(
            (item) =>
              item.code ===
              COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED
          )
        );
      });

      test(`${harnessId}: an inherited unsupported default is skipped without throwing`, async () => {
        const provider = create();
        const plan = await createBuilder(provider).plan(
          createSession("headless", props({ reasoningEffort: "bogus" }), {
            steps: [],
          })
        );
        assert.ok(!plan.cliArgs.includes(flag));
        assert.deepStrictEqual(provider.reasoningEffortMapper.levels, []);
      });

      test(`${harnessId}: an additionalArgs effort wins and ctrlyoke sends none`, async () => {
        const provider = create();
        const plan = await createBuilder(provider).plan(
          createSession(
            "headless",
            props({
              reasoningEffort: "high",
              additionalArgs: `${flag} low`,
            })
          )
        );
        assert.deepStrictEqual(effortArgs(plan.cliArgs, flag), ["low"]);
        assert.deepStrictEqual(provider.reasoningEffortMapper.levels, []);
        assert.ok(
          plan.diagnostics.some(
            (item) =>
              item.code ===
              COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_ADDITIONAL_ARGS_CONFLICT
          )
        );
      });
    }
  });

  suite("reasoning effort on Antigravity", () => {
    const props = (extra: Partial<ResolvedProperties>): ResolvedProperties => ({
      ...resolvedProperties,
      harness: HARNESS_IDS.ANTIGRAVITY_CLI,
      ...extra,
    });
    const plan = (extra: Partial<ResolvedProperties>) =>
      createBuilder(new AntigravityHarnessAdapter()).plan(
        createSession("headless", props(extra))
      );
    const valuesOf = (args: string[], flag: string) =>
      args.flatMap((arg, index) => (arg === flag ? [args[index + 1]] : []));
    const suffixOverridden = (diagnostics: { code: string }[]) =>
      diagnostics.some(
        (item) =>
          item.code ===
          COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_MODEL_SUFFIX_OVERRIDDEN
      );

    test("a suffixed model with a set effort launches under its base ID", async () => {
      const result = await plan({
        model: "gemini-4-neon-high",
        reasoningEffort: "low",
      });
      assert.deepStrictEqual(valuesOf(result.cliArgs, "--model"), [
        "gemini-4-neon",
      ]);
      assert.deepStrictEqual(valuesOf(result.cliArgs, "--effort"), ["low"]);
      assert.ok(suffixOverridden(result.diagnostics));
    });

    test("a matching suffix still launches under the base ID, without a note", async () => {
      const result = await plan({
        model: "gemini-4-neon-high",
        reasoningEffort: "high",
      });
      assert.deepStrictEqual(valuesOf(result.cliArgs, "--model"), [
        "gemini-4-neon",
      ]);
      assert.deepStrictEqual(valuesOf(result.cliArgs, "--effort"), ["high"]);
      assert.ok(!suffixOverridden(result.diagnostics));
    });

    for (const level of [undefined, null] as const) {
      test(`${JSON.stringify(level)} keeps the suffixed ID and sends no --effort`, async () => {
        const result = await plan({
          model: "gemini-4-neon-high",
          reasoningEffort: level,
        });
        assert.deepStrictEqual(valuesOf(result.cliArgs, "--model"), [
          "gemini-4-neon-high",
        ]);
        assert.ok(!result.cliArgs.includes("--effort"));
        assert.strictEqual(result.reasoningEffort, undefined);
      });
    }

    // What buildHarnessModelOptions carries: families, and no levels for an unsuffixed model.
    const familyLookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.ANTIGRAVITY_CLI]: [
        {
          value: "gemini-4-neon",
          reasoningEfforts: ["low", "medium", "high", "xhigh"],
        },
        { value: "gemini-pro-orchestrator", reasoningEfforts: [] },
      ],
    };
    const planWithFamilies = (extra: Partial<ResolvedProperties>) =>
      createBuilder(new AntigravityHarnessAdapter()).plan(
        createSession("headless", props(extra)),
        { modelReasoningEfforts: familyLookup }
      );

    test("a model with no suffix refuses every level before launch", async () => {
      await assert.rejects(
        planWithFamilies({
          model: "gemini-pro-orchestrator",
          reasoningEffort: "low",
        }),
        /doesn't accept the reasoning effort/
      );
      const none = await planWithFamilies({
        model: "gemini-pro-orchestrator",
        reasoningEffort: null,
      });
      assert.ok(!none.cliArgs.includes("--effort"));
    });

    test("without discovery, a model with no levels refuses before launch", async () => {
      await assert.rejects(
        createBuilder(new AntigravityHarnessAdapter()).plan(
          createSession(
            "headless",
            props({
              model: "gemini-pro-orchestrator",
              reasoningEffort: "low",
            })
          )
        ),
        /doesn't accept the reasoning effort/
      );
    });

    test("a family's base ID launches with --effort", async () => {
      const result = await planWithFamilies({
        model: "gemini-4-neon",
        reasoningEffort: "low",
      });
      assert.deepStrictEqual(valuesOf(result.cliArgs, "--model"), [
        "gemini-4-neon",
      ]);
      assert.deepStrictEqual(valuesOf(result.cliArgs, "--effort"), ["low"]);
    });

    test("a stored suffixed ID is validated against its family", async () => {
      const result = await planWithFamilies({
        model: "gemini-4-neon-high",
        reasoningEffort: "xhigh",
      });
      assert.deepStrictEqual(valuesOf(result.cliArgs, "--model"), [
        "gemini-4-neon",
      ]);
      await assert.rejects(
        planWithFamilies({
          model: "gemini-4-neon-high",
          reasoningEffort: "max",
        }),
        /doesn't accept the reasoning effort/
      );
    });

    test("an unlisted level written on the step fails before launch", async () => {
      await assert.rejects(
        plan({ model: "gemini-4-neon-high", reasoningEffort: "bogus" }),
        /doesn't accept the reasoning effort/
      );
    });
  });
  suite("reasoning effort on Codex", () => {
    const props = (extra: Partial<ResolvedProperties>): ResolvedProperties => ({
      ...resolvedProperties,
      harness: HARNESS_IDS.CODEX_CLI,
      ...extra,
    });
    const overrides = (args: readonly string[]) =>
      args.filter((arg) => arg.startsWith("model_reasoning_effort="));

    test("interactive sends one -c override and no turn params", async () => {
      const plan = await createBuilder(new CodexHarnessAdapter()).plan(
        createSession("interactive", props({ reasoningEffort: "low" }))
      );
      assert.deepStrictEqual(overrides(plan.cliArgs), [
        'model_reasoning_effort="low"',
      ]);
      assert.strictEqual(
        plan.reasoningEffort?.application.turnParams,
        undefined
      );
    });

    // Headless Codex picks app-server or exec from the installed CLI's
    // version, so pin it: a machine without Codex (CI) would otherwise get
    // exec mode and its `-c` override.
    test("headless carries the level as turn params and adds no argument", async () => {
      const adapter = new CodexHarnessAdapter(undefined, {
        getVersion: async () => "0.179.0",
      });
      const plan = await createBuilder(adapter).plan(
        createSession("headless", props({ reasoningEffort: "high" }))
      );
      assert.deepStrictEqual(overrides(plan.cliArgs), []);
      assert.deepStrictEqual(plan.reasoningEffort?.application.turnParams, {
        effort: "high",
      });
    });

    test("headless without app-server support sends one -c override to exec", async () => {
      const adapter = new CodexHarnessAdapter(undefined, {
        getVersion: async () => undefined,
      });
      const plan = await createBuilder(adapter).plan(
        createSession("headless", props({ reasoningEffort: "high" }))
      );
      assert.ok(plan.cliArgs.includes("exec"));
      assert.deepStrictEqual(overrides(plan.cliArgs), [
        'model_reasoning_effort="high"',
      ]);
    });

    for (const mode of ["interactive", "headless"] as const) {
      test(`${mode}: None sends nothing`, async () => {
        const plan = await createBuilder(new CodexHarnessAdapter()).plan(
          createSession(mode, props({ reasoningEffort: null }))
        );
        assert.deepStrictEqual(overrides(plan.cliArgs), []);
        assert.strictEqual(plan.reasoningEffort, undefined);
      });
    }

    for (const mode of ["interactive", "headless"] as const) {
      test(`${mode}: a level outside the harness list warns and sends no override or turn params`, async () => {
        const plan = await createBuilder(new CodexHarnessAdapter()).plan(
          createSession(mode, props({ reasoningEffort: "bogus-level" }))
        );
        assert.deepStrictEqual(overrides(plan.cliArgs), []);
        assert.strictEqual(plan.reasoningEffort, undefined);
        const warning = plan.diagnostics.find(
          (item) =>
            item.code ===
            COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED
        );
        assert.strictEqual(warning?.severity, "warning");
      });
    }
  });
  suite("reasoning effort on Qwen", () => {
    let workspaceRoot: string;
    let basePath: string;
    setup(async () => {
      workspaceRoot = await fsPromises.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-plan-qwen-effort-")
      );
      basePath = path.join(workspaceRoot, "system", "settings.json");
    });
    teardown(async () => {
      await removeTempDir(workspaceRoot);
    });

    const props = (extra: Partial<ResolvedProperties>): ResolvedProperties => ({
      ...resolvedProperties,
      harness: HARNESS_IDS.QWEN_CLI,
      ...extra,
    });
    const settingsMutation = (plan: { mutations: PreparedMutation[] }) =>
      plan.mutations.find(
        (mutation) =>
          mutation.description?.startsWith("Write Qwen") &&
          mutation.description.endsWith("hook settings")
      );
    const contentOf = (plan: { mutations: PreparedMutation[] }) => {
      const mutation = settingsMutation(plan);
      return mutation?.intendedContent
        ? (JSON.parse(mutation.intendedContent) as Record<string, any>)
        : undefined;
    };
    const planFor = (
      mode: "interactive" | "headless",
      extra: Partial<ResolvedProperties>,
      provider = new QwenHarnessAdapter(basePath)
    ) =>
      createBuilder(provider, workspaceRoot).plan(
        createSession(mode, props(extra))
      );

    for (const mode of ["interactive", "headless"] as const) {
      test(`${mode}: a level goes in the settings file, and a headless step with no hooks still gets one`, async () => {
        const provider = new QwenHarnessAdapter(basePath);
        const plan = await planFor(
          mode,
          { reasoningEffort: "high", hooks: null },
          provider
        );
        assert.strictEqual(contentOf(plan)?.model?.reasoningEffort, "high");
        const mutation = settingsMutation(plan)!;
        await mutation.apply();
        assert.ok(
          provider.getHeadlessSpawnEnv().QWEN_CODE_SYSTEM_SETTINGS_PATH,
          "the file is passed to Qwen"
        );
        await provider.cleanupWorkspaceArtifacts(workspaceRoot);
      });
    }

    test("keeps the hooks beside the level", async () => {
      const plan = await planFor("headless", {
        reasoningEffort: "low",
        hooks: [{ event: "stop", command: "echo done" }],
      });
      const content = contentOf(plan);
      assert.strictEqual(content?.model?.reasoningEffort, "low");
      assert.ok(content?.hooks?.Stop?.length > 0);
    });

    test("merges into the model object of the real system settings", async () => {
      await fsPromises.mkdir(path.dirname(basePath), { recursive: true });
      await fsPromises.writeFile(
        basePath,
        JSON.stringify({ model: { name: "qwen3.7-flash" }, other: 1 })
      );
      const plan = await planFor("headless", {
        reasoningEffort: "medium",
        hooks: null,
      });
      const content = contentOf(plan);
      assert.deepStrictEqual(content?.model, {
        name: "qwen3.7-flash",
        reasoningEffort: "medium",
      });
      assert.strictEqual(content?.other, 1);
    });

    for (const mode of ["interactive", "headless"] as const) {
      test(`${mode}: with no workspace folder the effort is not sent, and the plan warns`, async () => {
        const plan = await createBuilder(new QwenHarnessAdapter(basePath)).plan(
          createSession(mode, props({ reasoningEffort: "high", hooks: null }))
        );
        assert.strictEqual(plan.reasoningEffort, undefined);
        assert.strictEqual(settingsMutation(plan), undefined);
        const warning = plan.diagnostics.find(
          (item) =>
            item.code ===
            COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_NEEDS_WORKSPACE
        );
        assert.strictEqual(warning?.severity, "warning");
      });
    }

    for (const mode of ["interactive", "headless"] as const) {
      test(`${mode}: a level outside the harness list warns and writes no model.reasoningEffort`, async () => {
        const plan = await planFor(mode, {
          reasoningEffort: "bogus-level",
          hooks: [{ event: "stop", command: "echo done" }],
        });
        assert.strictEqual(plan.reasoningEffort, undefined);
        const content = contentOf(plan);
        assert.ok(content?.hooks, "the hook settings are still written");
        assert.strictEqual(content?.model?.reasoningEffort, undefined);
        const warning = plan.diagnostics.find(
          (item) =>
            item.code ===
            COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED
        );
        assert.strictEqual(warning?.severity, "warning");
      });
    }

    for (const level of [undefined, null] as const) {
      test(`${JSON.stringify(level)}: headless writes no file without hooks`, async () => {
        const plan = await planFor("headless", {
          reasoningEffort: level,
          hooks: null,
        });
        assert.strictEqual(settingsMutation(plan), undefined);
        assert.strictEqual(plan.reasoningEffort, undefined);
      });

      test(`${JSON.stringify(level)}: the settings file has no model key of its own`, async () => {
        const plan = await planFor("interactive", {
          reasoningEffort: level,
        });
        const content = contentOf(plan);
        assert.ok(content?.hooks);
        assert.ok(!("model" in content), JSON.stringify(content));
      });
    }

    test("None leaves an existing model object byte-identical", async () => {
      await fsPromises.mkdir(path.dirname(basePath), { recursive: true });
      await fsPromises.writeFile(
        basePath,
        JSON.stringify({ model: { name: "x" } })
      );
      const plan = await planFor("interactive", {});
      assert.deepStrictEqual(contentOf(plan)?.model, { name: "x" });
    });
  });

  suite("reasoning effort on OpenCode", () => {
    const MODEL = "opencode/gpt-6-luna";
    let restore: () => void;
    setup(() => {
      restore = setOpenCodeVersionProbe(async () => "opencode v1.3.16");
    });
    teardown(() => restore());

    const props = (extra: Partial<ResolvedProperties>): ResolvedProperties => ({
      ...resolvedProperties,
      harness: HARNESS_IDS.OPENCODE_CLI,
      model: MODEL,
      ...extra,
    });
    const modelValues = (args: readonly string[]) =>
      args.flatMap((arg, index) => (arg === "-m" ? [args[index + 1]] : []));
    const planFor = (
      provider: OpenCodeHarnessAdapter,
      mode: "interactive" | "headless",
      extra: Partial<ResolvedProperties>
    ) => createBuilder(provider).plan(createSession(mode, props(extra)));
    const applyInlineState = async (plan: { mutations: PreparedMutation[] }) =>
      plan.mutations
        .find(
          (mutation) =>
            mutation.description === "Prepare OpenCode inline execution state"
        )!
        .apply();

    for (const mode of ["interactive", "headless"] as const) {
      test(`OpenCode 1 ${mode}: -m carries the variant`, async () => {
        const plan = await planFor(new OpenCodeHarnessAdapter(), mode, {
          reasoningEffort: "low",
        });
        assert.deepStrictEqual(modelValues(plan.cliArgs), [`${MODEL}#low`]);
      });

      test(`OpenCode 1 ${mode}: None leaves -m bare`, async () => {
        const plan = await planFor(new OpenCodeHarnessAdapter(), mode, {
          reasoningEffort: null,
        });
        assert.deepStrictEqual(modelValues(plan.cliArgs), [MODEL]);
      });
    }

    test("OpenCode 1 headless: additionalArgs variant suppresses ctrlyoke effort", async () => {
      const plan = await planFor(new OpenCodeHarnessAdapter(), "headless", {
        reasoningEffort: "low",
        additionalArgs: "--variant high",
      });
      assert.deepStrictEqual(modelValues(plan.cliArgs), [MODEL]);
      assert.ok(
        plan.diagnostics.some(
          (item) =>
            item.code ===
            COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_ADDITIONAL_ARGS_CONFLICT
        )
      );
    });

    test("OpenCode 2 headless: -m carries the variant", async () => {
      const restoreV2 = setOpenCodeVersionProbe(async () => "opencode v2.6.3");
      try {
        const plan = await planFor(new OpenCodeHarnessAdapter(), "headless", {
          reasoningEffort: "low",
        });
        assert.deepStrictEqual(modelValues(plan.cliArgs), [`${MODEL}#low`]);
      } finally {
        restoreV2();
      }
    });

    test("OpenCode 2 interactive: the inline config model carries the variant and no -m is added", async () => {
      const restoreV2 = setOpenCodeVersionProbe(async () => "opencode v2.6.3");
      try {
        for (const [reasoningEffort, expected] of [
          ["max", `${MODEL}#max`],
          [null, MODEL],
        ] as const) {
          const provider = new OpenCodeHarnessAdapter();
          const plan = await planFor(provider, "interactive", {
            reasoningEffort,
            additionalArgs: "--auto",
          });
          assert.deepStrictEqual(modelValues(plan.cliArgs), []);
          await applyInlineState(plan);
          const config = JSON.parse(
            provider.getInteractiveSpawnEnv().OPENCODE_CONFIG_CONTENT!
          );
          assert.strictEqual(config.model, expected);
        }
      } finally {
        restoreV2();
      }
    });

    test("OpenCode 2 interactive: a -m in additionalArgs is left alone", async () => {
      const restoreV2 = setOpenCodeVersionProbe(async () => "opencode v2.6.3");
      try {
        const plan = await planFor(
          new OpenCodeHarnessAdapter(),
          "interactive",
          {
            reasoningEffort: "low",
            additionalArgs: "-m other/model",
          }
        );
        assert.deepStrictEqual(modelValues(plan.cliArgs), ["other/model"]);
      } finally {
        restoreV2();
      }
    });

    test("a variant already on the model is replaced by the effort, never stacked", async () => {
      const plan = await planFor(new OpenCodeHarnessAdapter(), "headless", {
        model: `${MODEL}#high`,
        reasoningEffort: "low",
      });
      assert.deepStrictEqual(modelValues(plan.cliArgs), [`${MODEL}#low`]);
      assert.strictEqual(plan.reasoningEffort?.level, "low");
    });

    test("a variant already on the model stays when no effort is asked for", async () => {
      const plan = await planFor(new OpenCodeHarnessAdapter(), "headless", {
        model: `${MODEL}#high`,
        reasoningEffort: null,
      });
      assert.deepStrictEqual(modelValues(plan.cliArgs), [`${MODEL}#high`]);
    });

    test("the effort is validated against the bare model, not the model with its variant", async () => {
      const modelReasoningEfforts: ModelReasoningEffortLookup = {
        [HARNESS_IDS.OPENCODE_CLI]: [
          { value: MODEL, reasoningEfforts: ["high", "max"] },
        ],
      };
      const planWith = (reasoningEffort: string) =>
        createBuilder(new OpenCodeHarnessAdapter()).plan(
          createSession(
            "headless",
            props({ model: `${MODEL}#high`, reasoningEffort })
          ),
          { modelReasoningEfforts }
        );
      assert.deepStrictEqual(modelValues((await planWith("max")).cliArgs), [
        `${MODEL}#max`,
      ]);
      await assert.rejects(
        planWith("low"),
        /doesn't accept the reasoning effort/
      );
    });

    test("with no model at the launch nothing is sent and the plan says why", async () => {
      for (const model of ["none", "no-provider-slash"]) {
        const plan = await planFor(new OpenCodeHarnessAdapter(), "headless", {
          model,
          reasoningEffort: "low",
        });
        assert.deepStrictEqual(modelValues(plan.cliArgs), [], model);
        assert.strictEqual(plan.reasoningEffort, undefined, model);
        assert.ok(
          plan.diagnostics.some(
            (item) =>
              item.code ===
              COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_NEEDS_MODEL
          ),
          model
        );
      }
    });

    test("the model the launch uses is the one validated and suffixed", async () => {
      class DefaultedOpenCode extends OpenCodeHarnessAdapter {
        // The model getModel() settles on when the resolved one is unusable.
        override reasoningEffortModel(): string | undefined {
          return "configured/default-model";
        }
      }
      const modelReasoningEfforts: ModelReasoningEffortLookup = {
        [HARNESS_IDS.OPENCODE_CLI]: [
          { value: "configured/default-model", reasoningEfforts: ["max"] },
        ],
      };
      // "low" is fine for the resolved model, but not for the one that launches.
      await assert.rejects(
        createBuilder(new DefaultedOpenCode()).plan(
          createSession(
            "headless",
            props({ model: "bad-format", reasoningEffort: "low" })
          ),
          { modelReasoningEfforts }
        ),
        /doesn't accept the reasoning effort/
      );
    });

    test("readbacks see the bare model ID", async () => {
      const provider = new OpenCodeHarnessAdapter();
      const plan = await planFor(provider, "headless", {
        reasoningEffort: "low",
      });
      await applyInlineState(plan);
      assert.strictEqual((provider as any).resolvedCurrentModel, MODEL);

      // The resumed-prompt plugin gets the bare ID from the suffixed flag.
      provider.buildInteractiveArgs(
        ["-m", `${MODEL}#low`, "-s", "ses_resumed"],
        "next"
      );
      assert.strictEqual(
        provider.getInteractiveSpawnEnv()[OPENCODE_RESUME_PROMPT_ENV.MODEL],
        MODEL
      );
    });
  });
});
