import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFileSync } from "child_process";
import { suite, teardown, test } from "mocha";
import { resolveChildLevel } from "../../core/ChildDefinitionResolver";
import {
  LIVE_SETTINGS_SOURCE,
  SnapshotSettingsSource,
  captureRunSettingsSnapshot,
} from "../../core/orchestration/SettingsDefaultsSources";
import {
  ExecutionPreviewService,
  defaultCommandDisplayShell,
  type ExecutionPreviewHarness,
} from "../../core/ExecutionPreviewService";
import type { PromptSections } from "../../core/HarnessIntegration";
import {
  COMMAND_DISPLAY_SHELLS,
  escapePowerShellArgument,
  escapePowerShellSingleQuotedBody,
  renderCommandForDisplay,
} from "../../types/CommandDisplayFormatter";
import { CliPromptPreparer } from "../../core/harness/shared/CliPromptPreparer";
import { ExecutionPlanBuilder } from "../../core/harness/shared/ExecutionPlanBuilder";
import { ClaudeHarnessAdapter } from "../../core/harness/claude/ClaudeHarnessAdapter";
import { PosixClaudeHarnessAdapter } from "../helpers/posixClaudeHarnessAdapter";
import { QwenHarnessAdapter } from "../../core/harness/qwen/QwenHarnessAdapter";
import type { IHarnessAdapter } from "../../core/harness/shared/interfaces/IHarnessAdapter";
import {
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  HARNESS_IDS,
  MCP_CAPABILITY_KEYS,
  PREVIEW_MUTATION_SCOPES,
  PREVIEW_SCOPES,
  SETTING_SCOPES,
  HOOK_EVENT_ORDER,
  PROMPT_DIAGNOSTIC_CODES,
  PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES,
  WORKTREE_MODES,
  DEFAULT_ERROR_BEHAVIOR_RETRIES,
  HEADLESS_PROMPT_DELIVERIES,
  FINAL_STEP_PHASES,
  PREVIEW_PROPERTY_SOURCES,
  PREVIEW_STEP_TYPES,
  PERMISSION_MODES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  formatSubWorkflowRunsLabel,
  type HeadlessPromptDelivery,
} from "../../types/DashboardConstants";
import { SUB_WORKFLOW_SOURCE_KINDS } from "../../types/SubWorkflowTypes";
import type {
  InlineChildPreview,
  StepExecutionPreview,
  WorkflowExecutionPreview,
} from "../../types/ExecutionPreviewTypes";
import {
  COMPATIBILITY_DIAGNOSTIC_CODES,
  type HarnessCapabilityRegistrySnapshot,
} from "../../types/CompatibilityTypes";
import type { PromptFile, PromptStep } from "../../types/CtrlYokeTypes";
import {
  resolveExecutionProperties,
  type ExecutionPropertyDefaults,
} from "../../types/ExecutionPropertyResolver";
import type { ExecutionPlan } from "../../core/harness/shared/ExecutionPlanBuilder";
import type { PreparedMutation } from "../../core/harness/shared/interfaces/PreparedMutation";
import {
  ConfigurationUtils,
  PATH_CONSTANTS,
} from "../../utils/ConfigurationUtils";
import { McpRegistryFileManager } from "../../utils/McpRegistryFileManager";
import { McpServerNormalizer } from "../../utils/McpServerNormalizer";
import { HarnessAdapterUtils } from "../../core/harness/shared/HarnessAdapterUtils";
import { ExternalRootsTrustStore } from "../../config/ExternalRootsTrustStore";
import type { WorkflowContext } from "../../types/WorkflowContextTypes";
import { pathsEqual } from "../../utils/PathCasing";
import type { ResolverWorkspaceFolder } from "../../platform/WorkspaceRootResolver";
import { configService } from "../../config/CtrlYokeConfigService";
import { ContextExpander } from "../../utils/ContextExpander";
import { PromptEditorSupportService } from "../../ui/PromptEditorSupportService";
import { createDashboardClientContext } from "../../ui/DashboardClientContext";

const fsPromises = fs.promises;
let temporaryRoots: string[] = [];

function createDefaults(): ExecutionPropertyDefaults {
  return {
    harness: HARNESS_IDS.CLAUDE_CLI,
    modelsByHarness: { [HARNESS_IDS.CLAUDE_CLI]: "default-model" },
    additionalArgsByHarness: {},
    executionMode: "headless",
    ctrlyokeMcpMode: "native",
    resumeSession: false,
    mcpServers: [],
    hooks: null,
  };
}

function createCapabilities(): HarnessCapabilityRegistrySnapshot {
  const provider = new ClaudeHarnessAdapter();
  const permissions = provider.toolPermissionMapper.capabilities;
  const hooks = provider.capabilities.hooks!;
  const mcp = provider.capabilities.mcp!;
  const promptInputs = provider.capabilities.promptInputs!;
  const state = {
    fidelity: "exact" as const,
    mechanism: "native" as const,
    verification: "verified" as const,
  };
  return {
    schemaVersion: 1,
    enabledDomains: ["permissions", "promptInputs", "hooks", "mcp"],
    harnesses: {
      [HARNESS_IDS.CLAUDE_CLI]: {
        available: true,
        version: "1.0.0",
        descriptor: {
          harnessId: HARNESS_IDS.CLAUDE_CLI,
          permissions,
          promptInputs,
          hooks,
          mcp,
        },
        effective: {
          permissions: {
            mode: state,
            allowedTools: state,
            deniedTools: state,
          },
          promptInputs: { images: state },
          hooks: Object.fromEntries(
            HOOK_EVENT_ORDER.map((event) => [event, state])
          ),
          mcp: { perServerToolFiltering: state },
        },
      },
    },
  } as HarnessCapabilityRegistrySnapshot;
}

function createPromptPreparer(
  buildPromptSections?: (prompt: PromptStep) => Promise<PromptSections>,
  workspaceRoot?: string,
  inlineGeneratedPromptOnStdin = false
): CliPromptPreparer {
  return new CliPromptPreparer({
    shouldOmitPreviouslyAttachedAgentsAndSkillsOnResume: () => false,
    buildPromptSections:
      buildPromptSections ??
      (async (prompt) => ({
        skillContent: null,
        agentContent: null,
        directFileRefs: [],
        imageFileRefs: [],
        sourceRuntimeCopies: [],
        sourceRuntimeReadReferences: [],
        excerptContent: null,
        userPromptText: prompt.prompt,
        skippedReferences: [],
      })),
    extractLeadingSlashCommand: () => null,
    isSimplePrompt: () => true,
    buildPriorContextXmlFromItems: () => "",
    getWorkspaceRoot: () => workspaceRoot,
    getTempFileSplitConfig: () => undefined,
    formatDirectFileRef: (value) => value,
    formatTempFileRef: (_manager, value) => value,
    formatCategorizedReferences: (
      _agents,
      _skills,
      _files,
      _context,
      _excerpts,
      prompts
    ) => prompts.join(" "),
    shouldInlineGeneratedPromptOnStdin: () => inlineGeneratedPromptOnStdin,
  });
}

function createHarness(
  workspaceRoot?: string,
  buildPromptSections?: (prompt: PromptStep) => Promise<PromptSections>,
  provider: IHarnessAdapter = new PosixClaudeHarnessAdapter(),
  inlineGeneratedPromptOnStdin = false
): ExecutionPreviewHarness {
  provider.config.inlinesGeneratedPromptOnStdin = inlineGeneratedPromptOnStdin;
  return {
    provider,
    promptPreparer: createPromptPreparer(
      buildPromptSections,
      workspaceRoot,
      inlineGeneratedPromptOnStdin
    ),
    executionPlanBuilder: new ExecutionPlanBuilder({
      provider,
      getWorkspaceRoot: () => workspaceRoot,
      getWorkspaceRoots: () => (workspaceRoot ? [workspaceRoot] : []),
      getExtensionPath: () => "extension",
      getExecutionMode: () => "headless",
      getInstallHookNotificationEvents: () => [],
      resolveCliCommand: async (command, args) => ({
        command,
        args: [...args],
        displayCommand: [command, ...args].join(" "),
        launcherKind: "direct",
      }),
    }),
  };
}

function createExecutionPlan(mutations: PreparedMutation[]): ExecutionPlan {
  const providerPreparation = {
    cliArgs: [],
    mutations,
    diagnostics: [],
  };
  const resolvedCommand = {
    command: "claude",
    args: [],
    displayCommand: "claude",
    launcherKind: "direct" as const,
  };
  return {
    resolvedCommand,
    args: [],
    cliArgs: [],
    mutations,
    providerPreparation,
    permissionApplication: { cliArgs: [], diagnostics: [] },
    mcpApplication: providerPreparation,
    effectiveToolPermissions: undefined,
    diagnostics: [],
    homeWorkspaceDiagnostics: [],
    tempFilePaths: [],
    deferredHookEnvironmentFilePaths: [],
    approvedExternalRoots: [],
  };
}

function createService(
  workspaceRoot?: string,
  plannedMutations?: PreparedMutation[],
  namedWorkspaceRoots?: readonly ResolverWorkspaceFolder[],
  buildPromptSections?: (prompt: PromptStep) => Promise<PromptSections>,
  capabilities: HarnessCapabilityRegistrySnapshot = createCapabilities(),
  platform: NodeJS.Platform = "linux"
): ExecutionPreviewService {
  const harness = createHarness(workspaceRoot, buildPromptSections);
  if (plannedMutations) {
    harness.executionPlanBuilder.plan = async () =>
      createExecutionPlan(plannedMutations);
  }
  return new ExecutionPreviewService({
    defaults: createDefaults(),
    capabilities,
    getHarness: () => harness,
    workspaceRoot,
    workspaceRoots: workspaceRoot ? [workspaceRoot] : [],
    namedWorkspaceRoots,
    extensionPath: "extension",
    hostCanProvidePty: false,
    platform,
  });
}

async function withTerminalShell<T>(
  shellExecutable: string,
  callback: () => Promise<T>
): Promise<T> {
  const originalGetTerminalSettings = ConfigurationUtils.getTerminalSettings;
  ConfigurationUtils.getTerminalSettings = () => ({
    ...originalGetTerminalSettings(),
    shellExecutable,
  });
  try {
    return await callback();
  } finally {
    ConfigurationUtils.getTerminalSettings = originalGetTerminalSettings;
  }
}

async function initGitRepo(repository: string): Promise<void> {
  execFileSync("git", ["init", repository], { stdio: "ignore" });
  execFileSync("git", [
    "-C",
    repository,
    "config",
    "user.email",
    "test@example.com",
  ]);
  execFileSync("git", [
    "-C",
    repository,
    "config",
    "user.name",
    "ctrlyoke test",
  ]);
  await fsPromises.writeFile(path.join(repository, "README.md"), "base\n");
  execFileSync("git", ["-C", repository, "add", "README.md"]);
  execFileSync("git", ["-C", repository, "commit", "-m", "base"], {
    stdio: "ignore",
  });
}

/**
 * What each agent path says about one folder outside the workspace. The four
 * paths are the harness `--add-dir` list, `@` expansion, the viewer's token
 * count and the dry run. They must agree for every default.
 */
interface OutsideFolderAnswers {
  addDir: boolean;
  expanded: boolean;
  tokenCounted: boolean;
  dryRunAddDir: boolean;
}

suite("every agent path agrees about an outside folder", () => {
  let workspace: string;
  let outside: string;
  let otherFolder: string;
  let file: string;
  let workflowPath: string;

  setup(async () => {
    configService.setCliOverlay({});
    workspace = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-agree-workspace-")
    );
    outside = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-agree-outside-")
    );
    // Only ever named in a setting; it never has to exist.
    otherFolder = path.join(os.tmpdir(), "ctrlyoke-agree-other-folder");
    file = path.join(outside, "scratch-notes.md");
    await fsPromises.writeFile(file, "alpha beta gamma delta epsilon", "utf8");
    workflowPath = path.join(workspace, "agree.ctrlyoke.json");
  });

  teardown(async () => {
    configService.setCliOverlay({});
    configService.setUserBackend({
      getAll: () => ({}),
      set: async () => ({}),
    });
    await fsPromises.rm(workspace, { recursive: true, force: true });
    await fsPromises.rm(outside, { recursive: true, force: true });
  });

  /**
   * The user trusts `outside` for opening in every case. The default then
   * decides whether agents get it. The workflow inherits the default.
   */
  async function answersFor(
    defaults: "all" | string[] | null | undefined
  ): Promise<OutsideFolderAnswers> {
    configService.setUserBackend({
      getAll: () => ({
        permissions: { trustedExternalRoots: [outside] },
        ...(defaults === undefined
          ? {}
          : { defaults: { trustedExternalRoots: defaults } }),
      }),
      set: async () => ({}),
    });
    // Inherits: the key is present but unset, as an omitted field reads.
    const workflow = {
      trustedExternalRoots: undefined,
      steps: [{ prompt: `Read @${file}` }],
    };
    const context = {
      filePath: workflowPath,
      stateRoot: workspace,
      workflowFile: workflow,
    };

    const dirs = HarnessAdapterUtils.getWorkspaceDirs(
      workspace,
      [],
      undefined,
      context
    );

    // Mirrors HarnessIntegration.getApprovedExternalRoots for this workflow.
    const approved =
      HarnessAdapterUtils.getDeclaredAgentExternalRoots(workspace, context) ??
      [];
    const expander = new ContextExpander({
      workspaceRoot: workspace,
      additionalTrustedRoots: [workspace, ...approved],
    });
    const split = await expander.expandContextSplit(`@${file}`);

    // The viewed workflow inherits, so its folders are the default's.
    const orchestrator = {
      getAgentExternalRootsForClient: () =>
        ConfigurationUtils.getAgentExternalRoots(
          ExternalRootsTrustStore.canonicalizeRoot(workspace),
          { declaredRoots: undefined }
        ),
      getViewSourceDefinitionPath: async () => undefined,
    };
    const emitted: unknown[] = [];
    const viewer = new PromptEditorSupportService(
      () => workspace,
      () => orchestrator as any,
      () => undefined
    );
    await viewer.handleAttachmentTokenCountRequest(
      createDashboardClientContext("viewer", (message) =>
        emitted.push(message)
      ),
      [`@${file}`]
    );
    const counts = (emitted[0] as { counts: Record<string, number> }).counts;

    const preview = await createService(workspace).build({
      workflow,
      sourcePath: workflowPath,
    });
    const args = preview.steps[0]?.command?.args ?? [];

    return {
      addDir: dirs.some((dir) => pathsEqual(dir, outside)),
      expanded: split.directFileRefs.length === 1,
      tokenCounted: counts[`@${file}`]! > 0,
      dryRunAddDir: args.some(
        (arg, index) =>
          arg === "--add-dir" && pathsEqual(args[index + 1] ?? "", outside)
      ),
    };
  }

  // Folders exist only after `setup`, so each case takes them as arguments.
  interface Folders {
    outside: string;
    other: string;
  }
  const cases: {
    name: string;
    defaults: (folders: Folders) => "all" | string[] | null | undefined;
    granted: boolean;
  }[] = [
    {
      name: "an unset default (all)",
      defaults: () => undefined,
      granted: true,
    },
    {
      name: "a list with the folder",
      defaults: ({ outside }) => [outside],
      granted: true,
    },
    {
      name: "a list with another folder",
      defaults: ({ other }) => [other],
      granted: false,
    },
    { name: "null", defaults: () => null, granted: false },
  ];
  for (const { name, defaults, granted } of cases) {
    test(`${name}: all four paths say ${granted}`, async () => {
      const answers = await answersFor(
        defaults({ outside, other: otherFolder })
      );
      assert.strictEqual(answers.addDir, granted, "--add-dir list");
      assert.strictEqual(answers.expanded, granted, "@ reference expansion");
      assert.strictEqual(answers.tokenCounted, granted, "token count");
      assert.strictEqual(answers.dryRunAddDir, granted, "dry-run --add-dir");
    });
  }
});

suite("ExecutionPreviewService", () => {
  teardown(async () => {
    for (const root of temporaryRoots.splice(0)) {
      await fsPromises.rm(root, { recursive: true, force: true });
    }
  });

  test("uses workflow name or source filename in previews, with inline fallback", async () => {
    const named = await createService().build({
      workflow: { name: "  Release workflow  ", steps: [] },
      sourcePath: "/workspace/release.ctrlyoke.yaml",
    });
    assert.strictEqual(named.workflow.name, "Release workflow");

    const emptyRequestName = await createService().build({
      workflow: { name: "Workflow from file", steps: [] },
      workflowName: "   ",
      sourcePath: "/workspace/release.ctrlyoke.yaml",
    });
    assert.strictEqual(emptyRequestName.workflow.name, "Workflow from file");

    const unnamed = await createService().build({
      workflow: { name: "   ", steps: [] },
      sourcePath: "/workspace/deploy.ctrlyoke.yaml",
    });
    assert.strictEqual(unnamed.workflow.name, "deploy");

    const inline = await createService().build({ workflow: { steps: [] } });
    assert.strictEqual(inline.workflow.name, "Unnamed workflow");
  });

  suite("unfinished steps", () => {
    test("reports each enabled empty step instead of throwing or previewing it", async () => {
      const preview = await createService().build({
        workflow: {
          steps: [
            { prompt: "write the code" },
            { prompt: "" },
            { type: "script", script: "   " },
            { prompt: "", enabled: false },
          ],
          finalStep: { prompt: "" },
        },
      });

      assert.deepStrictEqual(preview.unfinishedSteps, [
        {
          stepIndex: 1,
          message:
            "Step 2 is empty, so it can't run until it is written or disabled",
        },
        {
          stepIndex: 2,
          message:
            "Step 3 is empty, so it can't run until it is written or disabled",
        },
        {
          message:
            "Final step is empty, so it can't run until it is written or disabled",
        },
      ]);
      assert.deepStrictEqual(
        preview.steps.map((step) => step.stepIndex),
        [0],
        "only the finished step is previewed"
      );
      assert.strictEqual(preview.substitutionBlockers, undefined);
    });

    test("reports an unresolved step preset reference with its reason", async () => {
      const preview = await createService().build({
        workflow: {
          steps: [
            { prompt: "go" },
            {
              prompt: "",
              presetLink: {
                preset: "nowhere",
                fingerprint: "f",
                unresolved:
                  "Step preset 'nowhere' is not defined in this workflow.",
              },
            },
          ],
        },
      });

      assert.strictEqual(preview.unfinishedSteps?.length, 1);
      assert.strictEqual(preview.unfinishedSteps?.[0].stepIndex, 1);
      assert.match(
        preview.unfinishedSteps?.[0].message ?? "",
        /Step 2 can't run: Step preset 'nowhere' is not defined/
      );
    });

    test("leaves the field off when every enabled step has text", async () => {
      const preview = await createService().build({
        workflow: { steps: [{ prompt: "go" }, { prompt: "", enabled: false }] },
      });

      assert.strictEqual(preview.unfinishedSteps, undefined);
    });
  });

  test("reports inherited session collisions and group metadata on every offending step", async () => {
    const preview = await createService().build({
      workflow: {
        resumeSession: true,
        sessionId: "shared-session",
        steps: [
          { name: "alpha", prompt: "one" },
          { name: "beta", prompt: "two" },
        ],
        parallelGroups: [
          {
            id: "group",
            startIndex: 0,
            endIndex: 1,
            failFast: true,
          },
        ],
      },
    });

    assert.strictEqual(preview.parallelGroupPreflights[0].effectiveWidth, 6);
    assert.deepStrictEqual(
      preview.steps.map((step) => step.parallelGroupId),
      ["group", "group"]
    );
    for (const step of preview.steps) {
      const collision = step.diagnostics.find(
        (diagnostic) =>
          diagnostic.code ===
          PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES.SESSION_COLLISION
      );
      assert.ok(collision);
      assert.match(collision.message, /Step 1 \("alpha"\).*Step 2 \("beta"\)/);
    }
  });

  test("reports the workflow maxSteps cap and its source", async () => {
    const preview = await createService().build({
      workflow: {
        maxSteps: 3,
        steps: [{ prompt: "one" }, { prompt: "two" }],
      },
    });

    assert.deepStrictEqual(preview.steps[0]?.resolvedProperties.limits, {
      maxQueueSteps: 3,
      maxExecutionSeconds: -1,
      maxPromptTimeoutSeconds: -1,
      scriptTimeoutSeconds: 3600,
      maxStepsSource: "workflow maxSteps",
      violations: [],
    });
  });

  test("includes the effective sandbox application in each step preview", async () => {
    const workflow = { steps: [{ prompt: "contained", sandbox: true }] };
    const preview = await createService(
      path.join(os.tmpdir(), "sandbox-preview")
    ).build({ workflow });

    assert.deepStrictEqual(preview.steps[0]?.sandbox, {
      kind: "on",
      detail: "Claude Bash workspace-write, network per Claude settings",
    });

    // Claude's settings are written under the workspace, so without one
    // the step would not be contained and must not preview as sandboxed.
    const noWorkspace = await createService().build({ workflow });
    assert.strictEqual(noWorkspace.steps[0]?.sandbox?.kind, "off");
  });

  test("previews an explicit sandbox on an unsupported harness with the error instead of throwing", async () => {
    const provider = new QwenHarnessAdapter();
    const harness = createHarness(undefined, undefined, provider);
    const unsupported = {
      fidelity: "unsupported" as const,
      mechanism: "none" as const,
      verification: "verified" as const,
    };
    const capabilities = {
      schemaVersion: 1,
      enabledDomains: ["sandbox"],
      harnesses: {
        [HARNESS_IDS.QWEN_CLI]: {
          available: true,
          version: "1.0.0",
          descriptor: {
            harnessId: HARNESS_IDS.QWEN_CLI,
            permissions: provider.toolPermissionMapper.capabilities,
            sandbox: provider.capabilities.sandbox,
          },
          effective: { sandbox: { terminal: unsupported } },
        },
      },
    } as HarnessCapabilityRegistrySnapshot;
    const service = new ExecutionPreviewService({
      defaults: createDefaults(),
      capabilities,
      getHarness: () => harness,
      extensionPath: "extension",
      hostCanProvidePty: false,
      platform: "linux",
    });

    const preview = await service.build({
      workflow: {
        harness: HARNESS_IDS.QWEN_CLI,
        steps: [{ prompt: "contained", sandbox: true }],
      },
    });

    const diagnostic = preview.steps[0]?.diagnostics.find(
      (item) => item.code === COMPATIBILITY_DIAGNOSTIC_CODES.SANDBOX_UNSUPPORTED
    );
    assert.strictEqual(
      diagnostic?.severity,
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
    );
  });

  test("counts disabled queue entries against the limit in a scoped preview", async () => {
    const harness = createHarness();
    const service = new ExecutionPreviewService({
      defaults: createDefaults(),
      capabilities: createCapabilities(),
      getHarness: () => harness,
      extensionPath: "extension",
      hostCanProvidePty: false,
      dynamicQueueConfig: {
        maxSteps: 1,
        maxParallelSteps: 6,
        maxWorkflowExecutionTime: -1,
      },
    });
    const preview = await service.build({
      workflow: {
        steps: [
          { prompt: "included", enabled: false },
          { prompt: "outside scope" },
        ],
      },
      scope: { kind: PREVIEW_SCOPES.STEP, stepIndex: 1 },
    });

    assert.strictEqual(preview.steps.length, 1);
    assert.deepStrictEqual(
      preview.steps[0]?.resolvedProperties.limits.violations,
      ["Step count 2 exceeds limit 1"]
    );
  });

  test("allows different-harness auto-resume sessions at a shared boundary", async () => {
    const capabilities = createCapabilities();
    capabilities.harnesses[HARNESS_IDS.COPILOT_CLI] = {
      ...capabilities.harnesses[HARNESS_IDS.CLAUDE_CLI],
      descriptor: {
        ...capabilities.harnesses[HARNESS_IDS.CLAUDE_CLI].descriptor,
        harnessId: HARNESS_IDS.COPILOT_CLI,
      },
    };
    const preview = await createService(
      undefined,
      undefined,
      undefined,
      undefined,
      capabilities
    ).build({
      workflow: {
        resumeSession: true,
        steps: [
          {
            prompt: "before",
            _runtime: {
              harness: HARNESS_IDS.CLAUDE_CLI,
              model: "model",
              sessionId: "claude-session",
              startedAt: 1,
              completedAt: 2,
            },
          },
          { prompt: "one", harness: HARNESS_IDS.CLAUDE_CLI },
          { prompt: "two", harness: HARNESS_IDS.COPILOT_CLI },
        ],
        parallelGroups: [
          {
            id: "group",
            startIndex: 1,
            endIndex: 2,
            failFast: false,
          },
        ],
      },
    });
    assert.strictEqual(
      preview.diagnostics.some(
        (diagnostic) =>
          diagnostic.code ===
          PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES.SESSION_COLLISION
      ),
      false
    );
  });

  test("propagates configured hook compatibility diagnostics to workflow and step preview", async () => {
    const capabilities = createCapabilities();
    const installed = capabilities.harnesses[HARNESS_IDS.CLAUDE_CLI];
    installed.descriptor.hooks!.error = {
      ...installed.descriptor.hooks!.error,
      fidelity: "unsupported",
      mechanism: "none",
    };
    installed.effective!.hooks!.error = {
      fidelity: "unsupported",
      mechanism: "none",
      verification: "verified",
    };

    const preview = await createService(
      undefined,
      undefined,
      undefined,
      undefined,
      capabilities
    ).build({
      workflow: {
        steps: [
          {
            prompt: "uses an error hook",
            hooks: [{ event: "error", command: "node ./hook.js" }],
          },
        ],
      },
    });

    assert.ok(
      preview.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "compatibility.hooks.event.unsupported"
      )
    );
    assert.ok(
      preview.steps[0].diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "compatibility.hooks.event.unsupported"
      )
    );
  });

  test("propagates resolved image compatibility diagnostics to workflow and step preview", async () => {
    const capabilities = createCapabilities();
    const installed = capabilities.harnesses[HARNESS_IDS.CLAUDE_CLI];
    installed.descriptor.promptInputs!.images = {
      fidelity: "unsupported",
      mechanism: "none",
    };
    installed.effective!.promptInputs!.images = {
      fidelity: "unsupported",
      mechanism: "none",
      verification: "verified",
    };
    const imagePath = path.join(os.tmpdir(), "preview-image.png");

    const preview = await createService(
      undefined,
      undefined,
      undefined,
      async (prompt) => ({
        skillContent: null,
        agentContent: null,
        directFileRefs: [imagePath],
        imageFileRefs: [imagePath],
        sourceRuntimeCopies: [],
        sourceRuntimeReadReferences: [],
        excerptContent: null,
        userPromptText: prompt.prompt,
        skippedReferences: [],
      }),
      capabilities
    ).build({
      workflow: { steps: [{ prompt: `Review @${imagePath}` }] },
    });

    const diagnostic = preview.steps[0].diagnostics.find(
      (item) => item.code === "compatibility.promptInputs.images.unsupported"
    );
    assert.ok(diagnostic);
    assert.strictEqual(diagnostic.propertyPointer, "/steps/0/prompt");
    assert.strictEqual(diagnostic.sourceTier, "prompt");
    assert.ok(
      preview.diagnostics.some((item) => item.code === diagnostic.code)
    );
  });

  test("keeps translated MCP denials in the provider plan without duplicating analyzer diagnostics", async () => {
    const preview = await createService().build({
      workflow: {
        steps: [
          {
            prompt: "use the filtered server",
            toolPermissions: {
              mode: "custom",
              allowedTools: [],
              deniedTools: [],
            },
            mcpServers: [
              { id: "filtered", command: "node", deniedTools: ["blocked"] },
            ],
          },
        ],
      },
    });

    const step = preview.steps[0];
    assert.deepStrictEqual(step.mcpApplication?.servers[0].toolFilters, [
      "!blocked",
    ]);
    assert.ok(
      step.permissionApplication?.rules.some(
        (rule) => rule.rule === "mcp__filtered__blocked"
      )
    );
    assert.strictEqual(
      step.diagnostics.some(
        (diagnostic) =>
          diagnostic.capability ===
          MCP_CAPABILITY_KEYS.PER_SERVER_TOOL_FILTERING
      ),
      false
    );
  });

  test("resolves authored prompt-file paths at preview time after substitution", async () => {
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-prompt-file-")
    );
    temporaryRoots.push(workspaceRoot);
    const promptPath = path.join(workspaceRoot, "current.prompt.md");
    const sourcePath = path.join(workspaceRoot, "workflow.ctrlyoke.json");
    await fsPromises.writeFile(promptPath, "preview {{name}} contents", "utf8");

    const workflow: PromptFile = {
      vars: { name: "current" },
      steps: [{ prompt: "./{{name}}.prompt.md" }],
    };
    const preview = await createService(workspaceRoot).build({
      workflow,
      sourcePath,
      sourceDefinitionPath: sourcePath,
    });

    assert.ok(
      preview.steps[0].prompt?.sections.some((section) =>
        section.body?.includes("preview current contents")
      )
    );
    assert.ok(
      !JSON.stringify(preview.steps[0].prompt).includes("{{name}}.prompt.md")
    );
  });

  test("previews an inline child with its parent's reference base and trust identity", async () => {
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-inline-child-")
    );
    temporaryRoots.push(workspaceRoot);
    const flows = path.join(workspaceRoot, "flows");
    await fsPromises.mkdir(flows, { recursive: true });
    await fsPromises.writeFile(
      path.join(flows, "notes.prompt.md"),
      "FROM-FLOWS",
      "utf8"
    );
    const parentFile = path.join(flows, "parent.ctrlyoke.json");
    // The child's own working copy lives in run storage, beside nothing.
    const workingCopy = path.join(
      workspaceRoot,
      ".runs",
      "child",
      "run-1",
      "workflow.ctrlyoke.json"
    );
    const parentIdentity = path.join(flows, "parent identity");

    const harness = createHarness(workspaceRoot);
    const contexts: Array<WorkflowContext | undefined> = [];
    const plan = harness.executionPlanBuilder.plan.bind(
      harness.executionPlanBuilder
    );
    harness.executionPlanBuilder.plan = async (session, options) => {
      contexts.push(session.workflowContext);
      return plan(session, options);
    };
    const service = new ExecutionPreviewService({
      defaults: createDefaults(),
      capabilities: createCapabilities(),
      getHarness: () => harness,
      workspaceRoot,
      workspaceRoots: [workspaceRoot],
      extensionPath: "extension",
      hostCanProvidePty: false,
      platform: "linux",
    });
    const workflow: PromptFile = {
      trustedExternalRoots: ["/shared"],
      steps: [{ prompt: "./notes.prompt.md" }],
    };
    const preview = await service.build({
      workflow,
      sourcePath: workingCopy,
      sourceDefinitionPath: parentFile,
      workflowTrustSourcePath: parentIdentity,
      workingFilePath: workingCopy,
    });

    assert.ok(
      preview.steps[0].prompt?.sections.some((section) =>
        section.body?.includes("FROM-FLOWS")
      ),
      JSON.stringify(preview.steps[0].prompt)
    );
    assert.strictEqual(contexts.length, 1);
    assert.strictEqual(
      HarnessAdapterUtils.getWorkflowExternalRootsContext(workspaceRoot, {
        ...contexts[0],
        workflowFile: workflow,
      })?.identity,
      ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
        workspaceRoot,
        parentIdentity
      )
    );
  });

  test("rejects empty and missing prompt-file references during preview", async () => {
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-invalid-prompt-file-")
    );
    temporaryRoots.push(workspaceRoot);
    await fsPromises.writeFile(
      path.join(workspaceRoot, "empty.prompt.md"),
      " \n\t",
      "utf8"
    );
    const sourcePath = path.join(workspaceRoot, "workflow.ctrlyoke.json");

    await assert.rejects(
      createService(workspaceRoot).build({
        workflow: { steps: [{ prompt: "./empty.prompt.md" }] },
        sourceDefinitionPath: sourcePath,
      }),
      /empty after resolving|empty/i
    );
    await assert.rejects(
      createService(workspaceRoot).build({
        workflow: { steps: [{ prompt: "./missing.prompt.md" }] },
        sourceDefinitionPath: sourcePath,
      }),
      /could not be found/
    );
  });

  test("previews source-runtime resolutions, copies, and disclosure without writing", async () => {
    const executionRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-source-runtime-")
    );
    const sourceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-source-runtime-source-")
    );
    temporaryRoots.push(executionRoot, sourceRoot);
    const sourcePath = path.join(sourceRoot, "runtime", "session.log");
    const destinationPath = path.join(executionRoot, "runtime", "session.log");
    await fsPromises.mkdir(path.dirname(sourcePath), { recursive: true });
    await fsPromises.writeFile(sourcePath, "source log\n", "utf8");

    const preview = await createService(
      executionRoot,
      undefined,
      undefined,
      async (prompt) => ({
        skillContent: null,
        agentContent: null,
        directFileRefs: [destinationPath],
        imageFileRefs: [],
        sourceRuntimeCopies: [
          { reference: "@runtime/source.log", sourcePath, destinationPath },
        ],
        sourceRuntimeReadReferences: [
          "@runtime/other.log",
          "@runtime/another.log",
        ],
        excerptContent: null,
        userPromptText: prompt.prompt,
        skippedReferences: [],
      })
    ).build({
      workflow: { steps: [{ prompt: "Review @runtime/session.log" }] },
    });

    const step = preview.steps[0];
    assert.ok(
      step.workspaceMutations.some(
        (mutation) => mutation.path === destinationPath
      )
    );
    assert.strictEqual(fs.existsSync(destinationPath), false);
    assert.strictEqual(
      step.diagnostics.find(
        (diagnostic) =>
          diagnostic.code === PROMPT_DIAGNOSTIC_CODES.SOURCE_RUNTIME_DISCLOSURE
      )?.message,
      `Read from source checkout: @runtime/other.log, @runtime/another.log; Copied into worktree: @runtime/source.log → ${destinationPath}`
    );
    assert.strictEqual(
      step.prompt?.sections.find((section) => section.path === destinationPath)
        ?.path,
      destinationPath
    );
  });

  test("lists the skills a step's agent declares alongside its own", async () => {
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-agent-skills-")
    );
    temporaryRoots.push(workspaceRoot);
    const agentDir = path.join(workspaceRoot, ".ctrlyoke", "agents");
    await fsPromises.mkdir(agentDir, { recursive: true });
    await fsPromises.writeFile(
      path.join(agentDir, "skilled-preview.agent.md"),
      "---\nname: skilled-preview\nskills: [declared-skill, step-skill]\n---\nAgent body"
    );
    const inlineSkillPath = path.join(
      workspaceRoot,
      ".ctrlyoke",
      "skills",
      "inline-preview",
      "SKILL.md"
    );
    await fsPromises.mkdir(path.dirname(inlineSkillPath), { recursive: true });
    await fsPromises.writeFile(inlineSkillPath, "# Inline preview skill");

    const preview = await createService(workspaceRoot).build({
      workflow: {
        steps: [
          {
            prompt: "with agent",
            agent: "skilled-preview",
            skills: ["step-skill"],
          },
          { prompt: "agent only", agent: "skilled-preview", skills: null },
          { prompt: "no agent", skills: ["step-skill"] },
          { prompt: "use /skill:inline-preview" },
        ],
      },
    });

    assert.deepStrictEqual(
      preview.steps.map((step) => step.resolvedProperties.skills),
      [
        ["step-skill", "declared-skill"],
        ["declared-skill", "step-skill"],
        ["step-skill"],
        ["inline-preview"],
      ]
    );
  });

  test("uses shared planning paths and produces a step-scoped DTO", async () => {
    const workflow: PromptFile = {
      harness: HARNESS_IDS.CLAUDE_CLI,
      model: "opus",
      steps: [
        {
          name: "Inspect",
          prompt: "inspect {{target}}",
          toolPermissions: {
            mode: "custom",
            allowedTools: ["read"],
          },
        },
        { prompt: "not selected" },
      ],
      vars: { target: "src/app.ts" },
    };

    const preview = await createService().build({
      workflow,
      scope: { kind: PREVIEW_SCOPES.STEP, stepIndex: 0 },
      workflowName: "inspection",
    });

    assert.strictEqual(preview.steps.length, 1);
    assert.strictEqual(preview.steps[0].stepName, "Inspect");
    assert.strictEqual(preview.steps[0].resolvedProperties.model, "opus");
    assert.strictEqual(
      preview.steps[0].resolvedProperties.propertySources.model,
      "workflow"
    );
    assert.ok(preview.steps[0].command);
    const args = preview.steps[0].command?.args ?? [];
    assert.strictEqual(preview.steps[0].command?.promptOnStdin, true);
    assert.ok(
      !args.some((argument) => argument.includes("inspect src/app.ts"))
    );
    assert.strictEqual(args[args.indexOf("--input-format") + 1], "stream-json");
    assert.strictEqual(args[args.indexOf("--model") + 1], "opus");
    assert.ok(
      preview.steps[0].prompt?.sections.some((section) =>
        section.body?.includes("src/app.ts")
      )
    );
  });

  test("marks standard stdin and control-channel prompt delivery", async () => {
    const workflow: PromptFile = { steps: [{ prompt: "inspect" }] };
    const buildWith = (
      delivery: HeadlessPromptDelivery | undefined,
      hasControlChannel = false
    ) => {
      const harness = createHarness();
      if (!hasControlChannel) {
        Object.defineProperty(
          harness.provider,
          "createHeadlessControlChannel",
          { value: undefined }
        );
      }
      harness.provider.config.headlessPromptDelivery = delivery;
      return new ExecutionPreviewService({
        defaults: createDefaults(),
        capabilities: createCapabilities(),
        getHarness: () => harness,
        workspaceRoots: [],
        extensionPath: "extension",
        hostCanProvidePty: false,
        platform: "linux",
      }).build({ workflow });
    };

    const piped = await buildWith(HEADLESS_PROMPT_DELIVERIES.STDIN);
    assert.strictEqual(piped.steps[0].command?.promptOnStdin, true);
    const inline = await buildWith(undefined);
    assert.strictEqual(inline.steps[0].command?.promptOnStdin, undefined);
    const controlChannel = await buildWith(undefined, true);
    assert.strictEqual(controlChannel.steps[0].command?.promptOnStdin, true);
  });

  test("Dry Run preview includes inline generated prompt text for an opted-in harness", async () => {
    const root = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-inline-preview-")
    );
    temporaryRoots.push(root);
    const workflow: PromptFile = { steps: [{ prompt: "inspect the code" }] };
    const harness = createHarness(
      root,
      async (prompt) => ({
        skillContent: null,
        agentContent: "Preview agent instructions.",
        directFileRefs: [],
        imageFileRefs: [],
        sourceRuntimeCopies: [],
        sourceRuntimeReadReferences: [],
        excerptContent: null,
        userPromptText: prompt.prompt,
        skippedReferences: [],
      }),
      undefined,
      true
    );
    const preview = await new ExecutionPreviewService({
      defaults: createDefaults(),
      capabilities: createCapabilities(),
      getHarness: () => harness,
      workspaceRoots: [root],
      extensionPath: "extension",
      hostCanProvidePty: false,
      platform: "linux",
    }).build({ workflow });

    assert.ok(
      preview.steps[0].prompt?.sections.some((section) =>
        section.body?.includes("Preview agent instructions.")
      )
    );
    assert.ok(
      preview.steps[0].prompt?.sections.some((section) =>
        section.body?.includes("inspect the code")
      )
    );
  });

  test("omits MCP environment values while retaining structural key names", async () => {
    const root = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-")
    );
    temporaryRoots.push(root);
    const secret = "preview-very-secret-token-value";
    const workflow: PromptFile = {
      steps: [
        {
          prompt: "use the service",
          mcpServers: [
            {
              id: "private-service",
              command: "node",
              env: { PRIVATE_API_KEY: secret },
            },
          ],
        },
      ],
    };

    const writes: string[] = [];
    const originalWriteFile = fsPromises.writeFile;
    fsPromises.writeFile = (async (...args) => {
      writes.push(String(args[0]));
      return originalWriteFile(...args);
    }) as typeof fsPromises.writeFile;
    try {
      const preview = await createService(root).build({ workflow });
      const serialized = JSON.stringify(preview);
      assert.ok(serialized.includes("PRIVATE_API_KEY"));
      assert.ok(!serialized.includes(secret));
      assert.deepStrictEqual(
        preview.steps[0].mcpApplication?.servers[0].environmentKeys,
        ["PRIVATE_API_KEY"]
      );
      assert.deepStrictEqual(writes, []);
    } finally {
      fsPromises.writeFile = originalWriteFile;
    }
  });

  test("uses the same normalized MCP server set as execution planning", async () => {
    const root = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-mcp-normalization-")
    );
    const home = path.join(root, "home");
    await fsPromises.mkdir(home, { recursive: true });
    temporaryRoots.push(root);

    const originalHome = process.env.HOME;
    const originalUserProfile = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;

    try {
      const server = {
        id: "playwright",
        command: "node",
        args: ["playwright-server.js"],
      };
      const registry = new McpRegistryFileManager(root);
      await registry.addOrUpdate(server, SETTING_SCOPES.WORKSPACE);
      const defaults = createDefaults();
      const rawProperties = resolveExecutionProperties(
        { prompt: "use the service", mcpServers: ["playwright"] },
        { steps: [] },
        { defaults, hostCanProvidePty: false }
      ).properties;
      const executionProperties = (
        await McpServerNormalizer.applyFromRegistryWithDiagnostics(
          rawProperties,
          root,
          ""
        )
      ).properties;
      let executionServerIds: string[] = [];
      await HarnessAdapterUtils.planMcpConfigBlock(
        {
          promptIndex: 0,
          allPrompts: [],
          resolvedProperties: executionProperties,
        },
        root,
        "extension",
        async (
          _serverPath,
          _workspaceRoot,
          _workingFilePath,
          _env,
          servers
        ) => {
          executionServerIds = (servers ?? []).map((entry) => entry.id);
          return { cliArgs: [], mutations: [], diagnostics: [] };
        }
      );

      const preview = await createService(root).build({
        workflow: {
          steps: [{ prompt: "use the service", mcpServers: ["playwright"] }],
        },
      });

      assert.deepStrictEqual(
        preview.steps[0].resolvedProperties.mcpServerIds,
        executionServerIds
      );
      assert.deepStrictEqual(executionServerIds, ["playwright"]);
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = originalUserProfile;
    }
  });

  test("renders pasteable shell commands with each shell's quoting rules", () => {
    assert.strictEqual(defaultCommandDisplayShell("win32"), "powershell");
    assert.strictEqual(defaultCommandDisplayShell("linux"), "posix");

    const windows = renderCommandForDisplay(
      "node",
      ["a path/file.ts", "x&y"],
      defaultCommandDisplayShell("win32")
    );
    assert.ok(windows.startsWith("& 'node'"));
    assert.ok(windows.includes("'a path/file.ts'"));
    assert.ok(windows.includes("'x&y'"));

    assert.strictEqual(
      renderCommandForDisplay(
        "node",
        ["-e", "console.log('hi')"],
        "powershell"
      ),
      "& 'node' '-e' 'console.log(''hi'')'"
    );

    const cmd = renderCommandForDisplay(
      "node",
      ["a path/file.ts", "x&y"],
      "cmd"
    );
    assert.strictEqual(cmd, '^"node^" ^"a^ path/file.ts^" ^"x^&y^"');
    assert.ok(cmd.includes("^&"));
    assert.ok(cmd.includes("a^ path/file.ts"));

    const posix = renderCommandForDisplay(
      "/usr/bin/node",
      ["a path/file.ts", "it's ready"],
      defaultCommandDisplayShell("linux")
    );
    assert.strictEqual(
      posix,
      `'/usr/bin/node' 'a path/file.ts' 'it'"'"'s ready'`
    );
    assert.ok(posix.includes("'a path/file.ts'"));
    assert.ok(posix.includes(`'it'"'"'s ready'`));
  });

  test("escapes every PowerShell single-quote character", () => {
    for (const quote of ["'", "\u2018", "\u2019", "\u201A", "\u201B"]) {
      assert.strictEqual(
        escapePowerShellSingleQuotedBody(`a${quote}b`),
        `a${quote}${quote}b`
      );
      assert.strictEqual(
        escapePowerShellArgument(`a${quote}b`),
        `'a${quote}${quote}b'`
      );
      assert.ok(
        renderCommandForDisplay("tool", [`a${quote}b`], "powershell").includes(
          `'a${quote}${quote}b'`
        )
      );
    }
  });

  test("previews script steps with the resolved shell and display dialect", async () => {
    const script = "echo preview";

    const pinned = await withTerminalShell("powershell.exe", () =>
      createService(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "linux"
      ).build({
        workflow: { steps: [{ type: "script", script, shell: "cmd.exe" }] },
      })
    );
    assert.strictEqual(pinned.steps[0].command?.executable, "cmd.exe");
    assert.deepStrictEqual(pinned.steps[0].command?.args, [
      "/d",
      "/s",
      "/c",
      `"${script}"`,
    ]);
    assert.strictEqual(
      pinned.steps[0].command?.displayShell,
      COMMAND_DISPLAY_SHELLS.CMD
    );
    assert.strictEqual(
      pinned.steps[0].command?.requiresShellVerbatimArgs,
      true
    );

    const configured = await withTerminalShell("bash", () =>
      createService(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "win32"
      ).build({
        workflow: { steps: [{ type: "script", script }] },
      })
    );
    assert.strictEqual(configured.steps[0].command?.executable, "bash");
    assert.deepStrictEqual(configured.workflow.harnessIds, []);
    assert.deepStrictEqual(configured.steps[0].command?.args, ["-c", script]);
    assert.strictEqual(
      configured.steps[0].command?.displayShell,
      COMMAND_DISPLAY_SHELLS.POSIX
    );
    assert.strictEqual(
      configured.steps[0].command?.requiresShellVerbatimArgs,
      false
    );

    const autoDetected = await withTerminalShell(" ", () =>
      createService(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "win32"
      ).build({
        workflow: { steps: [{ type: "script", script }] },
      })
    );
    const command = autoDetected.steps[0].command;
    assert.ok(command);
    assert.ok(
      command.executable.toLowerCase().endsWith("pwsh.exe") ||
        command.executable.toLowerCase() === "powershell.exe"
    );
    assert.strictEqual(command.displayShell, COMMAND_DISPLAY_SHELLS.POWERSHELL);
    assert.strictEqual(command.requiresShellVerbatimArgs, false);
    assert.strictEqual(command.args[0], "-NoProfile");
    assert.strictEqual(command.args[1], "-Command");
    assert.ok(command.args[2]?.startsWith(script));
  });

  test("does not execute conditions or resolve external session state", async () => {
    let conditionExecuted = false;
    const workflow: PromptFile = {
      steps: [
        {
          prompt: "safe preview",
          preCondition: {
            script: 'node -e "condition"',
            onPass: "continue",
          },
          endCondition: {
            script: 'node -e "condition"',
            expected: "ok",
          },
        },
      ],
    };
    const preview = await createService().build({ workflow });
    conditionExecuted = preview.steps[0].conditions.pre[0].configured;
    assert.strictEqual(conditionExecuted, true);
    assert.strictEqual(preview.steps[0].conditions.end[0].configured, true);
    assert.ok(preview.steps[0].conditions.pre[0].scriptPath);
  });

  test("previews the implicit retry budget for onFail retry", async () => {
    const preview = await createService().build({
      workflow: {
        steps: [
          {
            prompt: "retry without a template",
            endCondition: {
              script: "check-result",
              onFail: "retry",
            },
          },
        ],
      },
    });

    assert.strictEqual(preview.steps[0].conditions.retry.maxAttempts, 2);
  });

  test("describes an unset onFail as retry when the retry prompt has a budget", async () => {
    const preview = await createService().build({
      workflow: {
        steps: [
          {
            prompt: "retry from a template",
            endCondition: {
              script: "git status --porcelain",
              operator: "isEmpty",
              maxRetries: 2,
              retryPrompt: "Commit your work.",
            },
          },
          {
            prompt: "no retry budget",
            endCondition: { script: "check-result" },
          },
        ],
      },
    });

    assert.match(
      preview.steps[0].conditions.end[0].description ?? "",
      /onFail=retry/
    );
    assert.match(
      preview.steps[1].conditions.end[0].description ?? "",
      /onFail=stopWorkflow/
    );
  });

  test("matches runtime failure-retry eligibility and defaults", async () => {
    const originalMaxRetries = ConfigurationUtils.getDefaultMaxRetries;
    const originalRetryPrompt = ConfigurationUtils.getDefaultRetryPrompt;
    const originalPassRetryPrompt =
      ConfigurationUtils.getDefaultPassRetryPrompt;
    ConfigurationUtils.getDefaultMaxRetries = () => 3;
    ConfigurationUtils.getDefaultRetryPrompt = () => "";
    ConfigurationUtils.getDefaultPassRetryPrompt = () => "";
    try {
      const cases: Array<{
        endCondition: PromptStep["endCondition"];
        expected: number;
      }> = [
        { endCondition: { script: "check", maxRetries: 3 }, expected: 1 },
        {
          endCondition: {
            script: "check",
            maxRetries: 3,
            onFail: "continue",
          },
          expected: 1,
        },
        {
          endCondition: { script: "check", onFail: "retry" },
          expected: 2,
        },
        {
          endCondition: {
            script: "check",
            retryPrompt: "try again",
          },
          expected: 4,
        },
        {
          endCondition: {
            script: "check",
            onPass: "retry",
            maxRetries: 3,
          },
          expected: 4,
        },
        {
          endCondition: { script: "check", onPass: "retry" },
          expected: DEFAULT_ERROR_BEHAVIOR_RETRIES + 1,
        },
      ];
      for (const { endCondition, expected } of cases) {
        const preview = await createService().build({
          workflow: { steps: [{ prompt: "retry preview", endCondition }] },
        });
        assert.strictEqual(
          preview.steps[0].conditions.retry.maxAttempts,
          expected
        );
      }
    } finally {
      ConfigurationUtils.getDefaultMaxRetries = originalMaxRetries;
      ConfigurationUtils.getDefaultRetryPrompt = originalRetryPrompt;
      ConfigurationUtils.getDefaultPassRetryPrompt = originalPassRetryPrompt;
    }
  });

  test("classifies mutation scope, warnings, and owned keys", async () => {
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-workspace-")
    );
    temporaryRoots.push(workspaceRoot);

    const tempPath = path.join(
      workspaceRoot,
      PATH_CONSTANTS.CTRLYOKE_DIR,
      PATH_CONSTANTS.TEMP_DIR,
      "hook-settings.json"
    );
    const reportedTempPath =
      process.platform === "win32"
        ? tempPath
            .replace(/\\/g, "/")
            .replace(/\.ctrlyoke\/temp/i, ".CTRLYOKE/TEMP")
        : tempPath;
    const mutations: PreparedMutation[] = [
      {
        path: reportedTempPath,
        intendedContent: '{"hooks": []}',
        description: "run-local hook settings",
        apply: async () => {},
      },
      {
        path: path.join(workspaceRoot, ".qwen", "settings.json"),
        ownedKeys: ["hooks", "trustedHooks"],
        description: "shared Qwen settings",
        apply: async () => {},
      },
      {
        path: path.join(os.homedir(), ".gemini", "config", "hooks.json"),
        description: "Antigravity global hooks",
        apply: async () => {},
      },
      {
        intendedContent: '{"fallbackKey": true}',
        description: "process state",
        apply: async () => {},
      },
    ];

    const preview = await createService(workspaceRoot, mutations).build({
      workflow: { steps: [{ prompt: "classify mutations" }] },
    });
    const actual = preview.steps[0].workspaceMutations;

    assert.deepStrictEqual(
      actual.map((mutation) => mutation.scope),
      [
        PREVIEW_MUTATION_SCOPES.RUN_LOCAL,
        PREVIEW_MUTATION_SCOPES.SHARED,
        PREVIEW_MUTATION_SCOPES.SHARED,
        PREVIEW_MUTATION_SCOPES.RUN_LOCAL,
      ]
    );
    assert.deepStrictEqual(actual[0].ownedKeys, ["hooks"]);
    assert.deepStrictEqual(actual[1].ownedKeys, ["hooks", "trustedHooks"]);
    assert.deepStrictEqual(actual[3].ownedKeys, ["fallbackKey"]);
    assert.strictEqual(actual[0].warning, undefined);
    assert.ok(actual[1].warning);
    assert.ok(actual[2].warning);
    assert.strictEqual(actual[3].warning, undefined);
    assert.strictEqual(actual[3].path, undefined);
    assert.strictEqual(actual[3].operation, "process-local");
  });

  test("classifies the cleanup mutation by its temp directory path", async () => {
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-cleanup-")
    );
    temporaryRoots.push(workspaceRoot);

    const preview = await createService(workspaceRoot).build({
      workflow: {
        hooks: [],
        steps: [{ prompt: "prepare hooks" }],
      },
    });
    const tempDirectory = path.join(
      workspaceRoot,
      PATH_CONSTANTS.CTRLYOKE_DIR,
      PATH_CONSTANTS.TEMP_DIR
    );
    const cleanup = preview.steps[0].workspaceMutations.find(
      (mutation) => mutation.path === tempDirectory
    );

    assert.ok(cleanup);
    assert.strictEqual(cleanup.scope, PREVIEW_MUTATION_SCOPES.RUN_LOCAL);
    assert.strictEqual(cleanup.warning, undefined);
  });

  test("never applies planned mutations during preview", async () => {
    let applied = false;
    const mutation: PreparedMutation = {
      path: path.join(os.tmpdir(), "ctrlyoke-preview-must-not-exist.json"),
      description: "preview-only mutation",
      apply: async () => {
        applied = true;
      },
    };

    const preview = await createService(undefined, [mutation]).build({
      workflow: { steps: [{ prompt: "read-only preview" }] },
    });

    assert.strictEqual(applied, false);
    assert.strictEqual(preview.steps[0]?.workspaceMutations.length, 1);
  });

  /**
   * A group of a prompt member, a `worktree: false` child and a `merge: true`
   * lane, previewed through the prompt member: the workflow-wide preview
   * does not render sub-workflow steps yet (spec "Execution preview"), but the
   * group preflight covers every member. The merge lane's issue names the
   * `worktree: false` child as an editor only when the parent runs in the main
   * checkout (`parentRunsInMainCheckout`).
   */
  async function mergeLaneEditors(
    worktree: PromptFile["worktree"]
  ): Promise<string> {
    const preview = await createService().build({
      workflow: {
        ...(worktree !== undefined ? { worktree } : {}),
        steps: [
          { name: "prompt member", prompt: "edit in place" },
          {
            type: "workflow",
            name: "main lane",
            workflow: { type: "script", script: "npm test", worktree: false },
          },
          {
            type: "workflow",
            name: "merge lane",
            workflow: {
              prompt: "lane work",
              worktree: { mode: "managed", merge: true },
            },
          },
        ],
        parallelGroups: [
          { id: "group", startIndex: 0, endIndex: 2, failFast: true },
        ],
      },
      scope: { kind: PREVIEW_SCOPES.STEP, stepIndex: 0 },
    });
    const issues = preview.steps.flatMap((step) =>
      step.diagnostics.filter(
        (diagnostic) =>
          diagnostic.code ===
          PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES.MERGE_INTO_SHARED_ROOT
      )
    );
    assert.strictEqual(issues.length, 1, JSON.stringify(issues));
    const editors = /which (.*) edits? in the same parallel group/.exec(
      issues[0].message
    );
    assert.ok(editors, issues[0].message);
    return editors[1];
  }

  test("a preview of a main-checkout workflow counts a worktree: false lane as editing its checkout", async () => {
    assert.strictEqual(
      await mergeLaneEditors(undefined),
      'Step 1 ("prompt member"), Step 2 ("main lane")'
    );
    // An explicit `worktree: false` workflow runs in the main checkout too.
    assert.strictEqual(
      await mergeLaneEditors(false),
      'Step 1 ("prompt member"), Step 2 ("main lane")'
    );
  });

  test("a preview of a managed-worktree workflow does not count a worktree: false lane as editing its checkout", async () => {
    assert.strictEqual(
      await mergeLaneEditors({ mode: "managed" }),
      'Step 1 ("prompt member")'
    );
  });

  test("a step preview reports a collision between two other members of its group", async () => {
    const namedLane = (name: string, branch: string) => ({
      type: "workflow" as const,
      name,
      workflow: { prompt: `${name} work`, worktree: branch },
    });
    const preview = await createService().build({
      workflow: {
        steps: [
          { name: "prompt member", prompt: "edit in place" },
          namedLane("docs", "ctrlyoke/docs"),
          namedLane("site", "refs/heads/ctrlyoke/docs"),
        ],
        parallelGroups: [
          { id: "group", startIndex: 0, endIndex: 2, failFast: true },
        ],
      },
      // The workflow members are outside this step's scope, so the previewed
      // member's preview carries its group's issues on them.
      scope: { kind: PREVIEW_SCOPES.STEP, stepIndex: 0 },
    });

    const collisions = preview.diagnostics.filter(
      (diagnostic) =>
        diagnostic.code ===
        PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES.WORKTREE_COLLISION
    );
    // Both members carry the same issue; the preview lists it once.
    assert.strictEqual(
      collisions.length,
      1,
      JSON.stringify(preview.diagnostics)
    );
    assert.strictEqual(
      collisions[0].severity,
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
    );
    assert.match(
      collisions[0].message,
      /^Step 2 \("docs"\), Step 3 \("site"\) use the same named worktree "ctrlyoke\/docs"/
    );
    // The prompt member's own preview is not blamed for it.
    assert.deepStrictEqual(
      preview.steps[0].diagnostics.filter(
        (diagnostic) =>
          diagnostic.code ===
          PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES.WORKTREE_COLLISION
      ),
      []
    );
  });

  test("omits the worktree preview when the workflow is not configured to use one", async () => {
    const preview = await createService().build({
      workflow: { steps: [{ prompt: "no worktree here" }] },
    });

    assert.strictEqual(preview.worktree, undefined);
  });

  test("reports worktree ineligibility instead of throwing when the workspace isn't a Git repository", async () => {
    const workspaceRoot = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-worktree-ineligible-")
    );
    temporaryRoots.push(workspaceRoot);

    const preview = await createService(workspaceRoot, undefined, [
      { name: "root", fsPath: workspaceRoot },
    ]).build({
      workflow: { worktree: true, steps: [{ prompt: "wants a worktree" }] },
    });

    assert.ok(preview.worktree);
    assert.strictEqual(preview.worktree.mode, WORKTREE_MODES.MANAGED);
    assert.strictEqual(preview.worktree.eligible, false);
    assert.ok(preview.worktree.eligibilityReason);
    // Ineligible means no worktree applies, so the command still runs in the
    // ordinary workspace root rather than a guessed worktree directory.
    assert.ok(pathsEqual(preview.steps[0].command!.cwd, workspaceRoot));
  });

  test("computes a deterministic named-worktree directory when no matching checkout exists yet", async function () {
    const parent = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-worktree-named-")
    );
    temporaryRoots.push(parent);
    const workspaceRoot = path.join(parent, "repository");
    await fsPromises.mkdir(workspaceRoot);
    await initGitRepo(workspaceRoot);

    const preview = await createService(workspaceRoot, undefined, [
      { name: "root", fsPath: workspaceRoot },
    ]).build({
      workflow: {
        worktree: "feature/preview-test",
        steps: [{ prompt: "wants a named worktree" }],
      },
    });

    assert.ok(preview.worktree);
    assert.strictEqual(preview.worktree.mode, WORKTREE_MODES.NAMED);
    assert.strictEqual(preview.worktree.branch, "feature/preview-test");
    assert.strictEqual(preview.worktree.eligible, true);
    assert.ok(preview.worktree.plannedDirectory);
    assert.strictEqual(preview.worktree.plannedDirectoryIsExact, false);
    assert.strictEqual(
      preview.steps[0].command!.cwd,
      preview.worktree.plannedDirectory
    );
  });

  test("shows substituted named-worktree fields in the dry-run preview", async function () {
    const parent = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-worktree-vars-")
    );
    temporaryRoots.push(parent);
    const workspaceRoot = path.join(parent, "repository");
    await fsPromises.mkdir(workspaceRoot);
    await initGitRepo(workspaceRoot);

    const preview = await createService(workspaceRoot, undefined, [
      { name: "root", fsPath: workspaceRoot },
    ]).build({
      workflow: {
        worktree: {
          mode: WORKTREE_MODES.NAMED,
          branch: "{{branch}}",
          base: "{{base}}",
          directory: "{{directory}}",
        },
        vars: {
          branch: "feature/preview-vars",
          base: "main",
          directory: "preview-dir",
        },
        steps: [{ prompt: "wants a named worktree" }],
      },
    });

    assert.deepStrictEqual(
      [
        preview.worktree?.branch,
        preview.worktree?.base,
        preview.worktree?.directory,
      ],
      ["feature/preview-vars", "main", "preview-dir"]
    );
  });

  test("lists substituted values next to the workflow and step fields", async () => {
    const preview = await createService().build({
      workflow: {
        maxSteps: "{{limit}}" as unknown as number,
        vars: { limit: "5", model: "opus", timeout: "30", label: "Lint" },
        steps: [
          { prompt: "inspect", model: "{{model}}", name: "{{label}} step" },
          {
            type: "script",
            script: "echo ok",
            timeoutSec: "{{timeout}}" as unknown as number,
          },
        ],
      },
    });

    assert.deepStrictEqual(preview.substitutions, [
      { path: "maxSteps", authored: "{{limit}}", value: "5" },
    ]);
    assert.strictEqual(
      preview.steps[0]?.resolvedProperties.limits.maxQueueSteps,
      5
    );
    assert.deepStrictEqual(preview.steps[0]?.substitutions, [
      { path: "name", authored: "{{label}} step", value: "Lint step" },
      { path: "model", authored: "{{model}}", value: "opus" },
    ]);
    assert.strictEqual(preview.steps[0]?.stepName, "Lint step");
    assert.strictEqual(preview.steps[0]?.resolvedProperties.model, "opus");
    assert.deepStrictEqual(preview.steps[1]?.substitutions, [
      { path: "timeoutSec", authored: "{{timeout}}", value: "30" },
    ]);
    assert.strictEqual(preview.substitutionBlockers, undefined);
  });

  test("reports a failed dispatch substitution as a step blocker instead of throwing", async () => {
    const preview = await createService().build({
      workflow: {
        vars: { timeout: "soon" },
        steps: [
          { prompt: "fine" },
          {
            type: "script",
            script: "echo ok",
            timeoutSec: "{{timeout}}" as unknown as number,
          },
        ],
      },
    });

    assert.deepStrictEqual(
      preview.steps.map((step) => step.stepIndex),
      [0]
    );
    assert.strictEqual(preview.substitutionBlockers?.length, 1);
    assert.strictEqual(preview.substitutionBlockers[0]?.stepIndex, 1);
    assert.match(
      preview.substitutionBlockers[0]?.message ?? "",
      /^steps\[1\]\.timeoutSec: variable "timeout" is "soon", expected /
    );
  });

  test("reports a failed run-start substitution as a run blocker with no step previews", async () => {
    const preview = await createService().build({
      workflow: {
        harness: "{{agentHarness}}" as unknown as PromptFile["harness"],
        vars: { agentHarness: "not-a-harness" },
        steps: [{ prompt: "one" }, { prompt: "two" }],
      },
    });

    assert.deepStrictEqual(preview.steps, []);
    assert.strictEqual(preview.workflow.stepCount, 2);
    assert.strictEqual(preview.substitutionBlockers?.length, 1);
    assert.strictEqual(preview.substitutionBlockers[0]?.stepIndex, undefined);
    assert.match(
      preview.substitutionBlockers[0]?.message ?? "",
      /^harness: variable "agentHarness" is "not-a-harness"/
    );
  });

  test("previews a root worktree preset reference as its substituted preset", async () => {
    const preview = await createService().build({
      workflow: {
        vars: { lane: "docs" },
        worktreePresets: {
          lane: { mode: "named", branch: "agent/{{lane}}" },
        },
        worktree: { use: "lane" },
        steps: [{ prompt: "one" }],
      },
    });

    assert.strictEqual(preview.substitutionBlockers, undefined);
    assert.strictEqual(preview.worktree?.mode, "named");
    assert.strictEqual(preview.worktree?.branch, "agent/docs");
    assert.deepStrictEqual(preview.substitutions, [
      {
        path: "worktree.branch",
        authored: "agent/{{lane}}",
        value: "agent/docs",
      },
    ]);
  });

  test("reports a root worktree reference its own catalog lacks as a run blocker", async () => {
    const preview = await createService().build({
      workflow: {
        worktree: { use: "missing" },
        steps: [{ prompt: "one" }],
      },
    });

    assert.deepStrictEqual(preview.steps, []);
    assert.deepStrictEqual(preview.substitutionBlockers, [
      { message: "worktree: Preset 'missing' isn't defined in this workflow." },
    ]);
  });

  test("blocks a run whose settings worktree default names no preset, and resolves a known one", async () => {
    const setting = ConfigurationUtils.getDefaultWorktreeSetting;
    const library = ConfigurationUtils.getWorktreePresets;
    try {
      ConfigurationUtils.getWorktreePresets = () => ({
        lane: { mode: "managed", merge: true },
      });
      ConfigurationUtils.getDefaultWorktreeSetting = () => ({ use: "gone" });
      const blocked = await createService().build({
        workflow: { steps: [{ prompt: "one" }] },
      });
      assert.deepStrictEqual(blocked.steps, []);
      assert.deepStrictEqual(blocked.substitutionBlockers, [
        {
          message:
            "defaults.worktree: Preset 'gone' isn't defined in this workflow.",
        },
      ]);

      // A workflow that sets its own worktree never reads the default.
      const authored = await createService().build({
        workflow: { worktree: false, steps: [{ prompt: "one" }] },
      });
      assert.strictEqual(authored.steps.length, 1);

      ConfigurationUtils.getDefaultWorktreeSetting = () => ({ use: "lane" });
      const resolved = await createService().build({
        workflow: { steps: [{ prompt: "one" }] },
      });
      assert.strictEqual(resolved.steps.length, 1);
      assert.ok(!resolved.substitutionBlockers?.length);
    } finally {
      ConfigurationUtils.getDefaultWorktreeSetting = setting;
      ConfigurationUtils.getWorktreePresets = library;
    }
  });

  test("an inline child resolves its worktree reference against a catalog settings seeded", async () => {
    const preview = await createService().build({
      workflow: {
        worktreePresets: { lane: { mode: "managed" } },
        _runtime: { settingsDefaultedKeys: ["worktreePresets"] },
        steps: [
          { prompt: "one" },
          {
            type: "workflow",
            workflow: {
              worktree: { use: "lane" },
              steps: [{ prompt: "a" }, { prompt: "b" }],
            },
          },
        ],
      } as never,
    });

    assert.ok(!preview.substitutionBlockers?.length);
    assert.deepStrictEqual(
      preview.steps.map((step) => step.stepIndex),
      [0, 1]
    );
  });

  test("reports an inline child's worktree reference its parent lacks as that step's blocker", async () => {
    const preview = await createService().build({
      workflow: {
        steps: [
          { prompt: "one" },
          {
            type: "workflow",
            workflow: {
              worktree: { use: "lane" },
              // The child's own catalog does not resolve its root reference.
              worktreePresets: { lane: { mode: "managed" } },
              steps: [{ prompt: "a" }, { prompt: "b" }],
            },
          },
        ],
      },
    });

    assert.deepStrictEqual(
      preview.steps.map((step) => step.stepIndex),
      [0]
    );
    assert.deepStrictEqual(preview.substitutionBlockers, [
      {
        stepIndex: 1,
        message: "worktree: Preset 'lane' isn't defined in this workflow.",
      },
    ]);
  });

  test("redacts credentials in substituted values and blocker messages", async () => {
    const token = "sk-abcdefghijklmnopqrstuvwxyz";
    const preview = await createService().build({
      workflow: {
        vars: { token },
        steps: [
          {
            type: "script",
            script: "echo ok",
            env: { API: "{{token}}" },
          },
          {
            type: "script",
            script: "echo ok",
            operator: "{{token}}" as unknown as "eq",
          },
        ],
      },
    });

    assert.ok(!JSON.stringify(preview).includes(token));
    assert.ok(
      preview.steps[0]?.substitutions?.some((f) => f.path === "env.API")
    );
    assert.strictEqual(preview.substitutionBlockers?.[0]?.stepIndex, 1);
  });

  test("reports the exact directory when the named branch already has a Git worktree checked out", async function () {
    const parent = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-worktree-exact-")
    );
    temporaryRoots.push(parent);
    const workspaceRoot = path.join(parent, "repository");
    await fsPromises.mkdir(workspaceRoot);
    await initGitRepo(workspaceRoot);
    const existingCheckout = path.join(parent, "existing-checkout");
    execFileSync("git", [
      "-C",
      workspaceRoot,
      "worktree",
      "add",
      existingCheckout,
      "-b",
      "feature/already-checked-out",
    ]);

    const preview = await createService(workspaceRoot, undefined, [
      { name: "root", fsPath: workspaceRoot },
    ]).build({
      workflow: {
        worktree: "feature/already-checked-out",
        steps: [{ prompt: "wants the existing worktree" }],
      },
    });

    assert.ok(preview.worktree);
    assert.strictEqual(preview.worktree.plannedDirectoryIsExact, true);
    assert.ok(
      pathsEqual(preview.worktree.plannedDirectory ?? "", existingCheckout)
    );
    assert.ok(pathsEqual(preview.steps[0].command!.cwd, existingCheckout));
  });

  test("classifies mutations under the worktree's own temp directory as run-local, not shared", async function () {
    const parent = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-worktree-mutation-")
    );
    temporaryRoots.push(parent);
    const workspaceRoot = path.join(parent, "repository");
    await fsPromises.mkdir(workspaceRoot);
    await initGitRepo(workspaceRoot);
    const existingCheckout = path.join(parent, "existing-checkout");
    execFileSync("git", [
      "-C",
      workspaceRoot,
      "worktree",
      "add",
      existingCheckout,
      "-b",
      "feature/worktree-mutation",
    ]);

    const worktreeTempPath = path.join(
      existingCheckout,
      PATH_CONSTANTS.CTRLYOKE_DIR,
      PATH_CONSTANTS.TEMP_DIR,
      "hook-settings.json"
    );
    const mutations: PreparedMutation[] = [
      {
        path: worktreeTempPath,
        intendedContent: '{"hooks": []}',
        description: "run-local hook settings inside the worktree",
        apply: async () => {},
      },
    ];

    const preview = await createService(workspaceRoot, mutations, [
      { name: "root", fsPath: workspaceRoot },
    ]).build({
      workflow: {
        worktree: "feature/worktree-mutation",
        steps: [{ prompt: "wants the existing worktree" }],
      },
    });

    assert.ok(preview.worktree);
    assert.strictEqual(preview.worktree.plannedDirectoryIsExact, true);
    const mutation = preview.steps[0].workspaceMutations.find((entry) =>
      pathsEqual(entry.path ?? "", worktreeTempPath)
    );
    assert.ok(mutation);
    assert.strictEqual(mutation.scope, PREVIEW_MUTATION_SCOPES.RUN_LOCAL);
    assert.strictEqual(mutation.warning, undefined);
  });

  test("computes a managed-worktree preview without an exact path, noting the run-ID dependency", async function () {
    const parent = await fsPromises.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preview-worktree-managed-")
    );
    temporaryRoots.push(parent);
    const workspaceRoot = path.join(parent, "repository");
    await fsPromises.mkdir(workspaceRoot);
    await initGitRepo(workspaceRoot);

    const preview = await createService(workspaceRoot, undefined, [
      { name: "root", fsPath: workspaceRoot },
    ]).build({
      workflow: {
        worktree: {
          mode: WORKTREE_MODES.MANAGED,
          setup: "npm ci -- {{package}}",
        },
        steps: [{ prompt: "wants a managed worktree" }],
      },
      variables: { package: "web" },
    });

    assert.ok(preview.worktree);
    assert.strictEqual(preview.worktree.mode, WORKTREE_MODES.MANAGED);
    assert.strictEqual(preview.worktree.eligible, true);
    assert.strictEqual(preview.worktree.plannedDirectory, undefined);
    assert.ok(preview.worktree.plannedDirectoryNotice);
    assert.strictEqual(preview.worktree.setupCommand, "npm ci -- web");
    // Managed mode can't know its real directory before a run allocates an
    // ID, so the command preview keeps showing the ordinary workspace root.
    assert.ok(pathsEqual(preview.steps[0].command!.cwd, workspaceRoot));
  });

  suite("sub-workflow steps", () => {
    /** A service whose plan builder records each planned step's context. */
    async function createRecordingService(): Promise<{
      service: ExecutionPreviewService;
      contexts: Array<WorkflowContext | undefined>;
    }> {
      const workspaceRoot = await fsPromises.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-preview-sub-workflow-")
      );
      temporaryRoots.push(workspaceRoot);
      const harness = createHarness(workspaceRoot);
      const contexts: Array<WorkflowContext | undefined> = [];
      const plan = harness.executionPlanBuilder.plan.bind(
        harness.executionPlanBuilder
      );
      harness.executionPlanBuilder.plan = async (session, options) => {
        contexts.push(session.workflowContext);
        return plan(session, options);
      };
      const service = new ExecutionPreviewService({
        defaults: createDefaults(),
        capabilities: createCapabilities(),
        getHarness: () => harness,
        workspaceRoot,
        workspaceRoots: [workspaceRoot],
        extensionPath: "extension",
        hostCanProvidePty: false,
        platform: "linux",
      });
      return { service, contexts };
    }

    function promptText(step: StepExecutionPreview): string {
      return (step.prompt?.sections ?? [])
        .map((section) => section.body ?? "")
        .join("\n");
    }

    test("previews a file child as one 'Runs <file>' entry with no expansion", async () => {
      const { service, contexts } = await createRecordingService();
      const preview = await service.build({
        workflow: {
          model: "parent-model",
          vars: { dir: "flows" },
          steps: [
            {
              type: "workflow",
              name: "verify",
              // A workflow path is never substituted (D11).
              workflow: "{{dir}}/verify.ctrlyoke.yaml",
            },
          ],
        },
      });

      assert.strictEqual(preview.steps.length, 1);
      const [step] = preview.steps;
      assert.strictEqual(step.type, PREVIEW_STEP_TYPES.WORKFLOW);
      assert.strictEqual(step.stepName, "verify");
      assert.deepStrictEqual(step.subWorkflow, {
        source: SUB_WORKFLOW_SOURCE_KINDS.FILE,
        workflowPath: "{{dir}}/verify.ctrlyoke.yaml",
      });
      assert.strictEqual(step.prompt, undefined);
      assert.strictEqual(step.command, undefined);
      assert.deepStrictEqual(step.workspaceMutations, []);
      // Nothing of the child is planned, and its harness is not the parent's.
      assert.strictEqual(contexts.length, 0);
      assert.deepStrictEqual(preview.workflow.harnessIds, []);
      assert.strictEqual(
        formatSubWorkflowRunsLabel("flows/verify.ctrlyoke.yaml"),
        "Runs flows/verify.ctrlyoke.yaml"
      );
    });

    test("previews an inline prompt lane as its materialized wrapped step", async () => {
      const { service, contexts } = await createRecordingService();
      const preview = await service.build({
        workflowName: "Release",
        workflow: {
          model: "parent-model",
          resumeSession: true,
          priorContext: "previous",
          vars: { target: "src/core" },
          steps: [
            { prompt: "plan it" },
            {
              type: "workflow",
              workflow: {
                prompt: "Implement {{target}} using $previous",
                worktree: { mode: WORKTREE_MODES.MANAGED, setup: "npm ci" },
              },
            },
          ],
        },
        variables: { target: "src/ui" },
        scope: { kind: PREVIEW_SCOPES.STEP, stepIndex: 1 },
      });

      assert.strictEqual(preview.steps.length, 1);
      const [step] = preview.steps;
      assert.strictEqual(step.stepIndex, 1);
      assert.strictEqual(step.type, PREVIEW_STEP_TYPES.PROMPT);
      // Inherited from the parent's root, as an ordinary step would be.
      assert.strictEqual(step.resolvedProperties.model, "parent-model");
      // Effective vars (host `--var` included), substituted once by the child.
      assert.match(promptText(step), /Implement src\/ui using \$previous/);
      assert.strictEqual(step.stepName, "Release · step 2");
      assert.ok(step.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.INLINE);
      assert.strictEqual(step.subWorkflow.childName, "Release · step 2");
      assert.strictEqual(
        step.subWorkflow.worktree?.mode,
        WORKTREE_MODES.MANAGED
      );
      assert.strictEqual(step.subWorkflow.worktree?.setupCommand, "npm ci");

      // The child run is a new run: its prompt is its first step, so
      // `$previous` and the inherited relative selectors address the child,
      // never the parent's output.
      assert.strictEqual(contexts.length, 1);
      assert.strictEqual(contexts[0]?.promptIndex, 0);
      assert.strictEqual(contexts[0]?.allPrompts?.length, 1);
      // Not the parent's run-scoped values: the child's own settings defaults.
      assert.strictEqual(
        contexts[0]?.workflowFile?.priorContext,
        LIVE_SETTINGS_SOURCE.read("priorContext")
      );
      assert.strictEqual(
        contexts[0]?.workflowFile?.resumeSession,
        LIVE_SETTINGS_SOURCE.read("resumeSession")
      );
      // The child's own settings default decides, as for any workflow's step.
      assert.strictEqual(
        step.resolvedProperties.continuationMode,
        LIVE_SETTINGS_SOURCE.read("resumeSession") ? "resume" : "new-session"
      );
    });

    test("inline preview excludes settings backfilled on the parent", async () => {
      const { service, contexts } = await createRecordingService();
      const workflow = {
        harness: "claude-cli" as const,
        model: "stale-model",
        steps: [{ type: "workflow" as const, workflow: { prompt: "child" } }],
        _runtime: { settingsDefaultedKeys: ["harness", "model"] },
      };
      await service.build({ workflow });
      // The parent's backfilled keys are not inherited: the child's own
      // settings defaults apply instead.
      assert.strictEqual(
        contexts[0]?.workflowFile?.harness,
        LIVE_SETTINGS_SOURCE.read("defaultHarness")
      );
      assert.notStrictEqual(contexts[0]?.workflowFile?.model, "stale-model");
    });

    test("previews an inline script child with its substituted command", async () => {
      const preview = await createService().build({
        workflow: {
          vars: { suite: "core" },
          steps: [
            {
              type: "workflow",
              name: "check {{suite}}",
              workflow: { type: "script", script: "npm test -- {{suite}}" },
            },
          ],
        },
      });

      assert.strictEqual(preview.steps.length, 1);
      const [step] = preview.steps;
      assert.strictEqual(step.type, PREVIEW_STEP_TYPES.SCRIPT);
      assert.strictEqual(step.stepName, "check core");
      assert.match(step.command?.displayCommand ?? "", /npm test -- core/);
      assert.deepStrictEqual(step.subWorkflow, {
        source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
        childName: "check core",
      });
      assert.deepStrictEqual(preview.workflow.harnessIds, []);
    });

    /** The prompt body, without the notice a headless harness appends. */
    function authoredPromptText(step: StepExecutionPreview): string {
      return promptText(step).replace(/ This headless session[\s\S]*$/u, "");
    }

    function nestedOf(step: StepExecutionPreview): InlineChildPreview {
      assert.ok(step.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.INLINE);
      assert.ok(step.subWorkflow.nested, "expected a nested child preview");
      return step.subWorkflow.nested;
    }

    test("an inline child previews with the settings defaults its launch resolves, from the run's snapshot", async () => {
      const snapshot = {
        ...captureRunSettingsSnapshot(),
        toolPermissionMode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["snapshot-allowed"],
        deniedTools: ["snapshot-denied"],
      };
      const inline = {
        toolPermissions: {
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: ["own"],
        },
        steps: [{ prompt: "a" }, { prompt: "b" }],
      };
      const wrapper = { type: "workflow", name: "lane", workflow: inline };
      const expected = resolveChildLevel(
        wrapper as never,
        {
          inherited: {},
          hostVars: {},
          displayName: "lane",
        } as never,
        new SnapshotSettingsSource(snapshot)
      ).definition;

      const preview = await createService().build({
        workflow: {
          _runtime: { settingsSnapshot: snapshot },
          steps: [{ prompt: "one" }, wrapper],
        } as never,
      });

      const child = nestedOf(preview.steps[1]);
      const permissions = child.steps[0].resolvedProperties.permissions;
      // Computed from the child's own explicit value: its allowed tools stay
      // and the snapshot fills only what it left unset, as execution does.
      assert.strictEqual(permissions.mode, expected.toolPermissions?.mode);
      assert.ok(permissions.allowedRules.some((rule) => rule.includes("own")));
      assert.ok(
        permissions.deniedRules.some((rule) =>
          rule.includes("snapshot-denied")
        ),
        JSON.stringify(permissions)
      );
      assert.deepStrictEqual(expected.toolPermissions?.deniedTools, [
        "snapshot-denied",
      ]);
    });

    test("an inline child labels its settings-defaulted values as defaults and its own as the workflow's", async () => {
      const wrapper = {
        type: "workflow",
        name: "lane",
        workflow: {
          model: "explicit-model",
          steps: [{ prompt: "a" }, { prompt: "b" }],
        },
      };
      const preview = await createService().build({
        workflow: { steps: [{ prompt: "one" }, wrapper] } as never,
      });

      const sources = nestedOf(preview.steps[1]).steps[0].resolvedProperties
        .propertySources;
      // Filled from settings, not written by the child.
      assert.strictEqual(
        sources.harness,
        PREVIEW_PROPERTY_SOURCES.GLOBAL_DEFAULT
      );
      // Written by the child.
      assert.strictEqual(sources.model, PREVIEW_PROPERTY_SOURCES.WORKFLOW);
    });

    test("resolves a script step reference to its preset's command and warns when it dangles", async () => {
      const preview = await createService().build({
        workflow: {
          vars: { dir: "src" },
          conditions: {
            typecheck: {
              usedAs: "any",
              script: "npm run typecheck -- --project tsconfig.json",
              params: ["TARGET"],
              onFail: "stopWorkflow",
            },
            gate: { usedAs: "endCondition", script: "true" },
          },
          steps: [
            {
              type: "script",
              use: "typecheck",
              params: { TARGET: "{{dir}}" },
              name: "Type check",
            },
            { type: "script", use: "missing" },
            { type: "script", use: "gate" },
          ],
        },
      });

      const [resolved, missing, wrongKind] = preview.steps;
      assert.strictEqual(resolved.type, "script");
      assert.strictEqual(resolved.stepName, "Type check");
      assert.ok(
        resolved.command?.displayCommand.includes("npm run typecheck") ?? false
      );
      assert.strictEqual(
        resolved.diagnostics.some(({ message }) => message.startsWith("use:")),
        false
      );
      for (const [step, text] of [
        [missing, /unknown condition preset 'missing'/],
        [wrongKind, /used as an end condition/],
      ] as const) {
        const warning = step.diagnostics.find(({ message }) =>
          message.startsWith("use:")
        );
        assert.strictEqual(warning?.severity, "warning");
        assert.match(warning?.message ?? "", text);
      }
    });

    test("resolves authored references in every prompt location with inline-local presets", async () => {
      const preview = await createService().build({
        workflow: {
          conditions: {
            gate: { usedAs: "endCondition", script: "parent-check" },
          },
          endCondition: { use: "gate" },
          steps: [
            { prompt: "inherits parent" },
            {
              type: "workflow",
              workflow: {
                conditions: {
                  gate: { usedAs: "endCondition", script: "child-check" },
                  other: { usedAs: "endCondition", script: "other-check" },
                },
                endCondition: { use: "gate" },
                steps: [
                  { prompt: "direct", endCondition: { use: "other" } },
                  {
                    parallel: [
                      { prompt: "inherits child" },
                      { prompt: "parallel", endCondition: { use: "other" } },
                    ],
                  },
                  { prompt: "dangling", endCondition: { use: "missing" } },
                ],
                finalStep: { prompt: "final", endCondition: { use: "other" } },
              },
            },
          ],
        },
      });
      assert.strictEqual(
        preview.steps[0].conditions.end[0].scriptPath,
        "parent-check"
      );
      const nested = nestedOf(preview.steps[1]);
      assert.deepStrictEqual(
        [...nested.steps, nested.finalStep!].map(
          (step) => step.conditions.end[0].scriptPath
        ),
        ["other-check", "child-check", "other-check", undefined, "other-check"]
      );
      const warning = nested.steps[3].diagnostics.find(({ message }) =>
        message.includes("unknown condition preset 'missing'")
      );
      assert.strictEqual(warning?.severity, "warning");
    });

    test("expands a multi-step inline child into its own steps, parallel group and final step", async () => {
      const preview = await createService().build({
        workflow: {
          model: "parent-model",
          steps: [
            {
              type: "workflow",
              name: "lane",
              workflow: {
                steps: [
                  { prompt: "one" },
                  { parallel: [{ prompt: "two" }, { prompt: "three" }] },
                  { prompt: "four" },
                ],
                finalStep: { prompt: "wrap up" },
              },
            },
          ],
        },
      });

      // The parent has one entry; the child's steps are inside it.
      assert.strictEqual(preview.steps.length, 1);
      const [entry] = preview.steps;
      assert.strictEqual(entry.type, PREVIEW_STEP_TYPES.WORKFLOW);
      assert.strictEqual(entry.stepName, "lane");
      assert.strictEqual(entry.prompt, undefined);
      assert.strictEqual(entry.command, undefined);
      const nested = nestedOf(entry);
      assert.strictEqual(
        nested.summary,
        "Inline workflow: 4 steps + final step"
      );
      assert.strictEqual(nested.queueStepCount, 4);
      assert.strictEqual(nested.finalStepOnly, false);
      assert.deepStrictEqual(
        nested.steps.map((step) => [step.stepIndex, authoredPromptText(step)]),
        [
          [0, "one"],
          [1, "two"],
          [2, "three"],
          [3, "four"],
        ]
      );
      assert.deepStrictEqual(
        nested.steps.map((step) => step.parallelGroupId !== undefined),
        [false, true, true, false]
      );
      assert.strictEqual(nested.parallelGroups.length, 1);
      assert.strictEqual(nested.parallelGroupPreflights.length, 1);
      assert.strictEqual(nested.parallelGroups[0].startIndex, 1);
      assert.strictEqual(nested.parallelGroups[0].endIndex, 2);
      assert.strictEqual(nested.finalStep?.stepIndex, 4);
      assert.strictEqual(authoredPromptText(nested.finalStep!), "wrap up");
      // The root's setting reaches every child step, final step included.
      for (const step of [...nested.steps, nested.finalStep!]) {
        assert.strictEqual(step.resolvedProperties.model, "parent-model");
      }
    });

    test("shows a final-step-only inline child distinctly", async () => {
      const preview = await createService().build({
        workflow: {
          steps: [
            {
              type: "workflow",
              workflow: { finalStep: { prompt: "only the final" } },
            },
          ],
        },
      });
      const nested = nestedOf(preview.steps[0]);
      assert.strictEqual(nested.summary, "Inline workflow: final step only");
      assert.strictEqual(nested.queueStepCount, 0);
      assert.strictEqual(nested.finalStepOnly, true);
      assert.deepStrictEqual(nested.steps, []);
      assert.strictEqual(
        authoredPromptText(nested.finalStep!),
        "only the final"
      );
    });

    test("expands nested inline children recursively and leaves a file child as one entry", async () => {
      const preview = await createService().build({
        workflow: {
          steps: [
            {
              type: "workflow",
              name: "outer",
              workflow: {
                steps: [
                  { prompt: "outer first" },
                  {
                    type: "workflow",
                    name: "inner",
                    workflow: {
                      steps: [{ prompt: "inner one" }, { prompt: "inner two" }],
                    },
                  },
                  {
                    type: "workflow",
                    name: "from file",
                    workflow: "flows/lane.ctrlyoke.yaml",
                  },
                ],
              },
            },
          ],
        },
      });

      const outer = nestedOf(preview.steps[0]);
      assert.strictEqual(outer.steps.length, 3);
      const inner = nestedOf(outer.steps[1]);
      assert.deepStrictEqual(
        inner.steps.map((step) => authoredPromptText(step)),
        ["inner one", "inner two"]
      );
      assert.deepStrictEqual(outer.steps[2].subWorkflow, {
        source: SUB_WORKFLOW_SOURCE_KINDS.FILE,
        workflowPath: "flows/lane.ctrlyoke.yaml",
      });
    });

    test("carries a nested inline definition through a shorthand workflow child", async () => {
      const preview = await createService().build({
        workflow: {
          steps: [
            {
              type: "workflow",
              workflow: {
                type: "workflow",
                workflow: { steps: [{ prompt: "deep" }] },
              },
            },
          ],
        },
      });
      assert.deepStrictEqual(
        nestedOf(preview.steps[0]).steps.map((step) =>
          authoredPromptText(step)
        ),
        ["deep"]
      );
    });

    test("a requested variable beats an inline vars default in a nested child", async () => {
      const workflow: PromptFile = {
        vars: { target: "parent" },
        steps: [
          {
            type: "workflow",
            workflow: {
              vars: { target: "inline" },
              steps: [{ prompt: "build {{target}}" }],
            },
          },
        ],
      };
      const requested = await createService().build({
        workflow,
        variables: { target: "cli" },
      });
      assert.strictEqual(
        authoredPromptText(nestedOf(requested.steps[0]).steps[0]),
        "build cli"
      );
      const defaulted = await createService().build({ workflow });
      assert.strictEqual(
        authoredPromptText(nestedOf(defaulted.steps[0]).steps[0]),
        "build inline"
      );
    });

    test("redacts a credential substituted into a nested child's step", async () => {
      const token = "sk-abcdefghijklmnopqrstuvwxyz";
      const preview = await createService().build({
        workflow: {
          vars: { token },
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  {
                    type: "script",
                    script: "echo ok",
                    env: { API: "{{token}}" },
                  },
                ],
                finalStep: { prompt: "use {{token}}" },
              },
            },
          ],
        },
      });
      const nested = nestedOf(preview.steps[0]);
      assert.ok(
        nested.steps[0].substitutions?.some((f) => f.path === "env.API")
      );
      assert.ok(!JSON.stringify(preview).includes(token));
    });

    test("a nested child's blocked substitution blocks the parent step", async () => {
      const preview = await createService().build({
        workflow: {
          vars: { timeout: "soon" },
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { prompt: "ok" },
                  {
                    type: "script",
                    script: "echo ok",
                    timeoutSec: "{{timeout}}" as unknown as number,
                  },
                ],
              },
            },
          ],
        },
      });
      assert.strictEqual(preview.steps.length, 0);
      assert.strictEqual(preview.substitutionBlockers?.[0]?.stepIndex, 0);
    });

    /**
     * A managed parent whose parallel group holds a prompt member, an inline
     * lane with `childWorktree` and a merge lane. The merge issue names every
     * step that edits the parent's shared checkout.
     */
    async function mergeIssueEditors(
      childWorktree: false | undefined
    ): Promise<{ preview: WorkflowExecutionPreview; editors: string }> {
      const preview = await createService().build({
        workflow: {
          worktree: { mode: WORKTREE_MODES.MANAGED },
          steps: [
            { name: "prompt member", prompt: "edit in place" },
            {
              type: "workflow",
              name: "inline lane",
              workflow: {
                prompt: "in place",
                ...(childWorktree !== undefined
                  ? { worktree: childWorktree }
                  : {}),
              },
            },
            {
              type: "workflow",
              name: "merge lane",
              workflow: {
                prompt: "lane work",
                worktree: { mode: "managed", merge: true },
              },
            },
          ],
          parallelGroups: [
            { id: "group", startIndex: 0, endIndex: 2, failFast: true },
          ],
        },
      });
      const issues = preview.steps.flatMap((step) =>
        step.diagnostics.filter(
          (diagnostic) =>
            diagnostic.code ===
            PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES.MERGE_INTO_SHARED_ROOT
        )
      );
      // The same issue is reported once per consuming step.
      const messages = new Set(issues.map((issue) => issue.message));
      assert.strictEqual(messages.size, 1, JSON.stringify(issues));
      const [message] = messages;
      const editors = /which (.*) edits? in the same parallel group/.exec(
        message
      );
      assert.ok(editors, message);
      return { preview, editors: editors[1] };
    }

    test("an inline child without its own worktree runs in the parent's worktree", async () => {
      const { preview, editors } = await mergeIssueEditors(undefined);
      assert.ok(preview.worktree, "the parent's own worktree is previewed");
      assert.deepStrictEqual(preview.steps[1].subWorkflow, {
        source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
        childName: "inline lane",
      });
      assert.strictEqual(
        editors,
        'Step 1 ("prompt member"), Step 2 ("inline lane")'
      );
    });

    test("an inline child with worktree: false runs in the main checkout, not the parent's worktree", async () => {
      const { preview, editors } = await mergeIssueEditors(false);
      assert.deepStrictEqual(preview.steps[1].subWorkflow, {
        source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
        childName: "inline lane",
      });
      assert.strictEqual(editors, 'Step 1 ("prompt member")');
    });

    test("an inline child whose only step is disabled stays in the preview with a note", async () => {
      const preview = await createService().build({
        workflow: {
          steps: [
            { prompt: "before" },
            {
              type: "workflow",
              name: "idle lane",
              workflow: { prompt: "never runs", enabled: false },
            },
            {
              type: "workflow",
              name: "skipped lane",
              enabled: false,
              workflow: { prompt: "not started" },
            },
            { prompt: "after" },
          ],
        },
      });
      // A disabled parent step is skipped, as any disabled step is. A child
      // whose own step is disabled still starts, so its entry stays.
      assert.deepStrictEqual(
        preview.steps.map((step) => step.stepIndex),
        [0, 1, 3]
      );
      const lane = preview.steps[1];
      assert.strictEqual(lane.type, PREVIEW_STEP_TYPES.WORKFLOW);
      assert.strictEqual(lane.stepName, "idle lane");
      assert.deepStrictEqual(lane.subWorkflow, {
        source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
        childName: "idle lane",
        note: SUB_WORKFLOW_DASHBOARD_LABELS.previewDisabledChildNote,
      });
    });

    test("names an inline child of an unnamed workflow after its file, as the launch does", async () => {
      const preview = await createService().build({
        workflow: {
          steps: [{ type: "workflow", workflow: { prompt: "in place" } }],
        },
        sourcePath: path.join(os.tmpdir(), "release.ctrlyoke.yaml"),
      });
      assert.deepStrictEqual(preview.steps[0].subWorkflow, {
        source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
        childName: "release · step 1",
      });
    });

    test("previews workflow members of a parallel group with the group's issues", async () => {
      const preview = await createService().build({
        workflow: {
          steps: [
            { name: "prompt member", prompt: "edit in place" },
            {
              type: "workflow",
              name: "file lane",
              workflow: "flows/lane.ctrlyoke.yaml",
            },
            {
              type: "workflow",
              name: "merge lane",
              workflow: {
                prompt: "lane work",
                worktree: { mode: WORKTREE_MODES.MANAGED, merge: true },
              },
            },
          ],
          parallelGroups: [
            { id: "group", startIndex: 0, endIndex: 2, failFast: true },
          ],
        },
      });

      assert.deepStrictEqual(
        preview.steps.map((step) => [
          step.stepIndex,
          step.type,
          step.parallelGroupId,
        ]),
        [
          [0, PREVIEW_STEP_TYPES.PROMPT, "group"],
          [1, PREVIEW_STEP_TYPES.WORKFLOW, "group"],
          [2, PREVIEW_STEP_TYPES.PROMPT, "group"],
        ]
      );
      const merge = preview.steps[2].diagnostics.filter(
        (diagnostic) =>
          diagnostic.code ===
          PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES.MERGE_INTO_SHARED_ROOT
      );
      assert.strictEqual(merge.length, 1, JSON.stringify(preview.steps[2]));
      // The child's own diagnostics are addressed to the parent step.
      for (const diagnostic of preview.steps[2].diagnostics) {
        if (diagnostic.consumer?.kind === FINAL_STEP_PHASES.QUEUE) {
          assert.strictEqual(diagnostic.consumer.stepIndex, 2);
        }
      }
    });

    test("previews a workflow finalStep, from a file or inline", async () => {
      const file = await createService().build({
        workflow: {
          steps: [{ prompt: "work" }],
          finalStep: {
            type: "workflow",
            workflow: "flows/final.ctrlyoke.yaml",
          },
        },
      });
      assert.strictEqual(file.steps[1].stepIndex, 1);
      assert.strictEqual(file.steps[1].type, PREVIEW_STEP_TYPES.WORKFLOW);

      // The editor's snapshot of an edited inline final step, previewed alone.
      const inline = await createService().build({
        workflowName: "Release",
        workflow: {
          steps: [{ prompt: "work" }],
          finalStep: {
            type: "workflow",
            workflow: { prompt: "wrap up", worktree: "lane/final" },
          },
        },
        scope: { kind: PREVIEW_SCOPES.STEP, stepIndex: 1 },
      });
      assert.strictEqual(inline.steps.length, 1);
      const [step] = inline.steps;
      assert.strictEqual(step.type, PREVIEW_STEP_TYPES.PROMPT);
      assert.ok(step.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.INLINE);
      assert.strictEqual(
        step.subWorkflow.childName,
        "Release · final step pass 1"
      );
      assert.strictEqual(step.subWorkflow.worktree?.mode, WORKTREE_MODES.NAMED);
      assert.strictEqual(step.subWorkflow.worktree?.branch, "lane/final");
    });

    test("leaves prompt and script steps beside a workflow step unchanged", async () => {
      const steps: PromptFile["steps"] = [
        { prompt: "first" },
        { type: "script", script: "echo two" },
      ];
      const alone = await createService().build({ workflow: { steps } });
      const beside = await createService().build({
        workflow: {
          steps: [
            ...steps,
            { type: "workflow", workflow: "flows/child.ctrlyoke.yaml" },
          ],
        },
      });
      // Only the queue length the limits count changes.
      const withoutLimits = (step: StepExecutionPreview) => ({
        ...step,
        resolvedProperties: { ...step.resolvedProperties, limits: undefined },
      });
      assert.deepStrictEqual(
        beside.steps.slice(0, 2).map(withoutLimits),
        alone.steps.map(withoutLimits)
      );
      assert.strictEqual(beside.steps[0].subWorkflow, undefined);
    });
  });
});
