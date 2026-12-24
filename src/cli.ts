import { isHarnessId } from "./types/DashboardConstants";
import { selectQueueRunEndFailure } from "./utils/RunEndReasonDerivation";
import {
  directContinuationOf,
  assertChildRunContinuable,
  ChildRunDirectActionError,
} from "./core/orchestration/ChildRunDirectAction";
import { ensureMinFsThreadpoolSize } from "./utils/ThreadPoolBootstrap";
ensureMinFsThreadpoolSize(64);

import { ChildRunStore } from "./core/orchestration/ChildRunStore";
import { assertLineageAvailable } from "./core/orchestration/RunTreeLockState";
import { isChildRunAddress, type RunAddress } from "./types/SubWorkflowTypes";
import { expandStepPresetReferences } from "./types/StepPresetLinks";
import { formatChildRunSelector } from "./utils/ChildRunSelector";
import { waitForUsageGuardResumes } from "./cli/CliUsageGuardWait";
import { recordContinueUsageGuardOverride } from "./cli/CliUsageGuardOverride";
import { Command } from "commander";
import chalk from "chalk";
import * as path from "path";
import { access, readFile, stat } from "fs/promises";

import { NodePlatformAdapter } from "./platform/NodePlatformAdapter";
import {
  applyCliPropertyOverrides,
  buildCliPropertyOverrides,
  persistForcedStepOverrides,
} from "./cli/CliPropertyOverrides";
import { ConsoleUserFeedbackSink } from "./platform/ConsoleUserFeedbackSink";
import type { ResolvedCliConfig } from "./platform/NodePlatformAdapter";
import { IntegrationFactory } from "./core/IntegrationFactory";
import { WorkflowInstance } from "./core/WorkflowInstance";
import { SubWorkflowLauncher } from "./core/orchestration/SubWorkflowLauncher";
import type { SubWorkflowInstance } from "./types/SubWorkflowTypes";
import {
  createCliSubWorkflowInstance,
  createCliWorkflowInstance,
  disposeCliRunTreeLockHosts,
} from "./cli/CliWorkflowInstanceFactory";
import { mergeCliVarsIntoWorkflow } from "./cli/CliVarOverrides";
import { rebaseWorkflowStepPaths } from "./core/WorkflowStepPathRebaser";
import type { ParallelGroupTopology } from "./core/ParallelGroupTopology";
import {
  EXECUTION_STATES,
  EXECUTION_MODES,
  FINAL_STEP_PHASES,
  RUNNER_IDS,
  PROMPT_FILE_RESOLUTION_STATUSES,
  STEP_TYPES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  CLI_VALIDATE_TARGET_KINDS,
  CLI_VALIDATE_ERROR_CODES,
  WORKFLOW_VALIDATION_WARNING_CODES,
  getHarnessDisplayName,
  STEP_STATUS,
  RUN_DEFINITION_DECISIONS,
} from "./types/DashboardConstants";
import type {
  CliValidateStrictPolicy,
  HarnessId,
  RunDefinitionDecision,
} from "./types/DashboardConstants";
import type {
  FinalStepRuntimeState,
  RunnerHostIdentity,
} from "./types/CtrlYokeTypes";
import { readStoredHarnessQuota } from "./core/harness/shared/usage/HarnessUsageService";
import {
  getFinalStepPassCount,
  projectWorktreeRuntime,
} from "./types/CtrlYokeTypes";
import type { CompatibilityDiagnostic } from "./types/CompatibilityTypes";
import {
  isPromptStep,
  isExecutionStep,
  type PromptFile,
  type RunRef,
  type WorkflowKey,
  type WorkingFile,
  type WorkflowValidationWarning,
} from "./types/CtrlYokeTypes";
import { configService } from "./config/CtrlYokeConfigService";
import {
  createUserConfigBackend,
  createWorkspaceConfigBackend,
} from "./config/FileConfigBackend";
import type { PartialCtrlYokeSettings } from "./types/CtrlYokeSettings";
import type { QueueState } from "./types/CtrlYokeTypes";
import type { OutputExecutionTarget } from "./types/OutputHistoryTypes";
import { CliTerminalOutputGate } from "./cli/CliTerminalOutputGate";
import {
  defaultShutdownTimers,
  installTwoStageShutdown,
} from "./cli/SignalShutdown";
import { inheritedTerminalOwnership } from "./utils/InheritedTerminalOwnership";
import {
  DOCS_URLS,
  PROCESS_SIGNALS,
  TRUST_DECISIONS,
} from "./types/DashboardConstants";
import { CliRunProgressReporter } from "./cli/CliRunProgressReporter";
import { CliTerminalFormatter } from "./cli/CliTerminalFormatter";
import { formatCliRunHeaderLabel } from "./cli/CliRunHeader";
import {
  CLI_INTERRUPTED_EXIT_CODE,
  CLI_USAGE_EXIT_CODE,
  CliUsageError,
  getExitCode as getTypedExitCode,
  reportCliError,
} from "./cli/CliExitCode";
import {
  buildCliJsonResult,
  deriveCliRunEndReason,
  buildCliPreviewJsonResult,
  buildCliValidationJsonResult,
  type CliValidationJsonHarness,
} from "./cli/CliJsonResultBuilder";
import { resolveCliSubWorkflowLevels } from "./cli/CliSubWorkflowLevels";
import { Log } from "./utils/Log";
import { getWorkspaceModelReasoningEfforts } from "./utils/WorkspaceModelReasoningEfforts";
import { setRuntimeMode } from "./utils/RuntimeMode";
import {
  ensureCtrlyokeShimsExecutable,
  getCtrlyokeBinDirectory,
  registerCtrlyokeBinDirectory,
  resolvePackageRootFromEntry,
} from "./utils/CtrlyokeCliPath";
import { aboutCommand } from "./cli/CliAboutCommand";
import { uninstallCommand } from "./cli/CliUninstallCommand";
import {
  commitGeneratedChanges,
  generateCommitMessageForChanges,
} from "./cli/CommitCommand";
import { noteCliInstallation } from "./cli/CliInstallationNotice";
import {
  applyRunStateRefusal,
  trackRunStateRefusals,
} from "./cli/CliSchemaRefusal";
import { ConfigurationUtils } from "./utils/ConfigurationUtils";
import {
  ExternalRootsTrustStore,
  externalRootsTrustStore,
} from "./config/ExternalRootsTrustStore";
import { secretGrantsTrustStore } from "./config/SecretGrantsTrustStore";
import { WorkingFileManager } from "./core/WorkingFileManager";
import {
  RUN_CONTINUATION_ACTIONS,
  RunContinuationService,
} from "./core/orchestration/RunContinuationService";
import { WorkflowLineageRepository } from "./core/orchestration/WorkflowLineageRepository";
import { readRunLaunchContext } from "./core/orchestration/RunLaunchContextReader";
import { OutputHistoryManager } from "./core/orchestration/OutputHistoryManager";
import { WorkspaceInitializer } from "./core/orchestration/WorkspaceInitializer";
import { createPriorContextResolver } from "./core/orchestration/AddressedPriorContextResolver";
import {
  getAuthoredSourcePath,
  PromptFileParser,
} from "./core/PromptFileParser";
import { resolveWorkflowTrustSourcePath } from "./utils/WorkflowTrustIdentity";
import { readRunTrustSourcePath } from "./core/orchestration/RunTrustSource";
import * as WorkflowPaths from "./utils/WorkflowPaths";
import {
  resolveCliChildRun,
  resolveCliRunRefAtLineage,
  resolveCliWorkflowKey,
} from "./cli/CliRunSelector";
import { runContinueDryRun } from "./cli/ContinueDryRunCommand";
import { CONTINUE_PREVIEW_COMMANDS } from "./core/orchestration/ContinuationPreview";
import { resolveCliFileArgument } from "./cli/CliFileArgument";
import {
  applyCliAppendOverrides,
  parseCliPromptFile,
} from "./cli/CliPromptFile";
import {
  registerRunCommand,
  registerRunScopedCommands,
  type AppendOptions,
  type ContinueOptions,
  type RerunOptions,
  type RunCommandOptions,
} from "./cli/CliRunCommandDefinitions";
import { registerHistoryCommands } from "./cli/HistoryCommandDefinitions";
import {
  exportRunCommand,
  registerExportCommand,
} from "./cli/RunExportCommand";
import {
  importRunCommand,
  registerImportCommand,
} from "./cli/RunImportCommand";
import { registerUsageCommand } from "./cli/UsageCommandDefinitions";
import { usageCommand } from "./cli/UsageCommands";
import { registerStatusCommand } from "./cli/StatusCommandDefinitions";
import { registerServerCommand } from "./cli/ServerCommand";
import { statusCommand } from "./cli/CliStatusCommand";
import { registerWaitCommand } from "./cli/WaitCommandDefinitions";
import { waitCommand } from "./cli/RunWaitCommand";
import {
  CLI_CLOSED_PIPE_EXIT_CODE,
  exitQuietlyOnClosedPipe,
  isClosedPipeError,
  stopWorkflowOnClosedPipe,
} from "./cli/CliClosedPipe";
import { registerStepCommands } from "./cli/StepCommandDefinitions";
import { registerSecretCommands } from "./cli/SecretCommandDefinitions";
import {
  pruneHistoryCommand,
  relinkHistoryCommand,
  type HistoryCommandIo,
} from "./cli/HistoryCommands";
import {
  emptyTrashCommand,
  deleteHistoryCommand,
  listTrashCommand,
  purgeTrashCommand,
  restoreTrashCommand,
} from "./cli/HistoryTrashCommands";
import {
  listHistoryCommand,
  runsHistoryCommand,
  searchHistoryCommand,
  stepsHistoryCommand,
  showHistoryCommand,
  type HistoryInspectionCommandIo,
} from "./cli/HistoryInspectionCommands";
import {
  createStepCommandContext,
  editStepCommand,
  removeStepCommand,
  reorderStepsCommand,
  reviewRunDefinitionCommand,
} from "./cli/StepCommands";
import type {
  StepDefinitionReviewOptions,
  StepEditOptions,
  StepRemoveOptions,
  StepReorderOptions,
} from "./cli/StepCommandDefinitions";
import {
  checkSecretsCommand,
  createCliSecretCommandDependencies,
  createSecretCommandIo,
  listSecretsCommand,
  removeSecretCommand,
  setSecretCommand,
  trustSecretGrantsCommand,
} from "./cli/SecretCommands";
import { registerLicenseCommands } from "./cli/LicenseCommandDefinitions";
import {
  activateLicenseCommand,
  createCliLicenseCommandDependencies,
  deactivateLicenseCommand,
  licenseStatusCommand,
  type LicenseCommandDependencies,
} from "./cli/LicenseCommands";
import {
  findUnapprovedStepSecretGrants,
  formatAppendedUnapprovedSecretGrantsWarning,
  getWorkflowSecretGrants,
} from "./utils/SecretResolver";
import { resolveCliExecutionMode } from "./cli/CliExecutionMode";
import {
  VarSubstitutionValidationError,
  VarSubstitutor,
} from "./utils/VarSubstitutor";
import { findVariablePlaceholders } from "./utils/VariablePlaceholders";
import { confirmYesNo } from "./cli/CliConfirm";
import {
  trustExternalRootsCommand as reviewExternalRootsCommand,
  type TrustExternalRootsOptions,
} from "./cli/ExternalRootsTrustCommands";
import {
  askOnceForAll,
  createCliTrustIo,
  ensureCliTrustDecided,
  type CliTrustRequest,
} from "./cli/CliTrustGate";
import {
  TRUST_WORKSPACE_SETTINGS_COMMAND,
  ensureWorkspaceSettingsDecided,
  trustWorkspaceSettingsCommand,
  type TrustWorkspaceSettingsOptions,
} from "./cli/WorkspaceSettingsTrustCommands";
import { bootstrapCliWorkspace } from "./cli/CliWorkspaceBootstrap";
import { ExecutionPreviewService } from "./core/ExecutionPreviewService";
import { HarnessCapabilityRegistry } from "./core/HarnessCapabilityRegistry";
import type { HarnessCapabilitySource } from "./core/HarnessCapabilityRegistry";
import { SettingsPropertyResolver } from "./utils/SettingsPropertyResolver";
import { PromptFileResolver } from "./core/PromptFileResolver";
import {
  resolveSubWorkflowReference,
  type SubWorkflowFileStep,
} from "./core/SubWorkflowReferenceStep";
import type { WorkflowExecutionPreview } from "./types/ExecutionPreviewTypes";
import { repoToplevel } from "./utils/GitUtils";
import {
  ProjectStateRegistry,
  getStateHomeWarning,
} from "./utils/ProjectStateRegistry";
import { ctrlyokeStateHome } from "./utils/ProjectStatePaths";
import {
  getFrozenRunHistoryLocation,
  initializeRunHistoryLocation,
  isRunHistoryLocationInitialized,
} from "./utils/RunHistoryStoragePolicy";
import {
  analyzeCliCompatibility,
  assertCliValidateHarnessId as assertHarnessId,
  hasCliValidationFailures,
  isUnfinishedStepWarning,
  parseCliValidateStrictPolicy,
  selectCliValidationHarnesses,
  type CliValidationTarget,
} from "./cli/CliValidation";
import { CTRLYOKE_VERSION } from "./utils/BuildConfig";
import { getErrorMessage } from "./utils/ErrorUtils";

// Mark this process as the standalone CLI binary before anything else runs.
setRuntimeMode(RUNNER_IDS.CLI);
// Harnesses this CLI spawns resolve `ctrlyoke` to this same install. A tarball
// packed on Windows carries no executable bit, so restore it like the extension does.
registerCtrlyokeBinDirectory(resolvePackageRootFromEntry(__filename));

// A newer ctrlyoke's run state refused mid-run surfaces as a failed step; this
// lets the run exit 2 ("update ctrlyoke") instead of 1 (CLI_DISTRIBUTION_PLAN §3.4).
const runStateRefusals = trackRunStateRefusals();
const cliBinDirectory = getCtrlyokeBinDirectory();
if (cliBinDirectory) {
  ensureCtrlyokeShimsExecutable(cliBinDirectory);
}

/** Determine a structured exit code from the final queue state. */
function getExitCode(
  state: QueueState,
  finalStepRuntime?: FinalStepRuntimeState
): number {
  return getTypedExitCode(state, finalStepRuntime);
}

const cliRunnerHostIdentity: RunnerHostIdentity = {
  runner: RUNNER_IDS.CLI,
  hostInstanceId: crypto.randomUUID(),
  pid: process.pid,
};

const version = CTRLYOKE_VERSION;

/**
 * Report a usage error raised before a command's action runs. Under `--json`,
 * `run` keeps its run-result object and every other command gets the generic
 * error envelope.
 */
function reportPreActionUsageError(
  message: string,
  commandName: string | undefined,
  json: boolean,
  workspaceRoot: string = process.cwd()
): void {
  reportCliError(new CliUsageError(message), {
    json,
    envelope:
      commandName === CLI_RUN_OPERATION_KINDS.RUN
        ? (errorMessage) =>
            buildCliJsonResult({ workspaceRoot, error: errorMessage })
        : undefined,
  });
}

const program = new Command();
program.exitOverride((error) => {
  const args = process.argv.slice(2);
  if (error.exitCode !== 0 && args.includes("--json")) {
    reportPreActionUsageError(
      error.message.replace(/^error: /i, ""),
      args[0],
      true
    );
  }
  process.exit(error.exitCode === 0 ? 0 : CLI_USAGE_EXIT_CODE);
});

const CLI_RUN_OPERATION_KINDS = {
  RUN: "run",
  RERUN: "rerun",
  APPEND: "append",
  CONTINUE: "continue",
} as const;

program
  .name("ctrlyoke")
  .description(
    "One interface for every CLI coding agent. `ctrlyoke server` opens the full ctrlyoke dashboard in a browser, no VS Code needed, and `ctrlyoke run` runs prompt and workflow files from a terminal or CI."
  )
  .version(version)
  .addHelpText("afterAll", `\nDocumentation: ${DOCS_URLS.CLI_REFERENCE}`);

// Tell the user once when a newer VS Code extension shares this machine's
// state (dev/backlog/CLI_DISTRIBUTION_PLAN.md §3.4 rule 2).
program.hook("preAction", () =>
  noteCliInstallation(
    version,
    resolvePackageRootFromEntry(__filename),
    (message) => console.error(chalk.yellow(message))
  )
);

program.hook("preAction", async (_thisCommand, actionCommand) => {
  const options = actionCommand.optsWithGlobals() as {
    cwd?: string;
    json?: boolean;
  };
  if (options.cwd === undefined) return;

  let isDirectory = false;
  try {
    isDirectory = (await stat(path.resolve(options.cwd))).isDirectory();
  } catch {
    // Treat missing paths and inaccessible paths alike as invalid workspaces.
  }
  if (!isDirectory) {
    reportPreActionUsageError(
      `--cwd ${options.cwd} is not a directory`,
      actionCommand.name(),
      options.json === true,
      path.resolve(options.cwd)
    );
  }
});

registerRunCommand(program, async (file, options) => {
  await runCommand(file, options);
});
registerServerCommand(program);

registerRunScopedCommands(program, {
  rerun: rerunCommand,
  append: appendCommand,
  continue: continueCommand,
});

registerHistoryCommands(program, {
  prune: (options) =>
    handleHistoryCommand(
      pruneHistoryCommand(options, {
        writeOut: (message) => console.log(message),
        writeErr: (message) => console.error(chalk.yellow(message)),
        isInteractive: !!process.stdin.isTTY && !!process.stdout.isTTY,
        confirm: confirmYesNo,
      })
    ),
  relink: (oldPath, newPath, options) =>
    handleHistoryCommand(
      relinkHistoryCommand(oldPath, newPath, options, {
        writeOut: (message) => console.log(message),
        writeErr: (message) => console.error(chalk.yellow(message)),
        isInteractive: !!process.stdin.isTTY && !!process.stdout.isTTY,
        confirm: confirmYesNo,
      })
    ),
  list: (options) =>
    handleHistoryCommand(
      listHistoryCommand(options, createHistoryInspectionCommandIo()),
      options.json === true,
      "history list"
    ),
  runs: (options) =>
    handleHistoryCommand(
      runsHistoryCommand(options, createHistoryInspectionCommandIo()),
      options.json === true,
      "history runs"
    ),
  show: (options) =>
    handleHistoryCommand(
      showHistoryCommand(options, createHistoryInspectionCommandIo()),
      options.json === true,
      "history show"
    ),
  steps: (options) =>
    handleHistoryCommand(
      stepsHistoryCommand(options, createHistoryInspectionCommandIo()),
      options.json === true,
      "history steps"
    ),
  delete: (options) =>
    handleHistoryCommand(
      deleteHistoryCommand(options, createHistoryInspectionCommandIo()),
      options.json === true,
      "history delete"
    ),
  search: (query, options) =>
    handleHistoryCommand(
      searchHistoryCommand(query, options, createHistoryInspectionCommandIo()),
      options.json === true,
      "history search"
    ),
  trash: {
    list: (options) =>
      handleHistoryCommand(
        listTrashCommand(options, createHistoryInspectionCommandIo()),
        options.json === true,
        "history trash list"
      ),
    restore: (entryId, options) =>
      handleHistoryCommand(
        restoreTrashCommand(
          entryId,
          options,
          createHistoryInspectionCommandIo()
        )
      ),
    purge: (entryId, options) =>
      handleHistoryCommand(
        purgeTrashCommand(entryId, options, createHistoryCommandIo())
      ),
    empty: (options) =>
      handleHistoryCommand(
        emptyTrashCommand(options, createHistoryCommandIo())
      ),
  },
});

registerExportCommand(program, (options) =>
  handleHistoryCommand(
    exportRunCommand(version, options, {
      writeOut: (message) => console.log(message),
      writeErr: (message) => console.error(chalk.yellow(message)),
    }),
    options.json === true,
    "export"
  )
);

registerImportCommand(program, async (options) => {
  let continuationExitCode: number | undefined;
  await handleHistoryCommand(
    importRunCommand(
      options,
      {
        writeOut: (message) => console.log(message),
        writeErr: (message) => console.error(message),
      },
      {
        continueRun: async (workflowKey, runRef, cwd, outputOptions) => {
          continuationExitCode = await runCommand(
            undefined,
            {
              workflow: workflowKey,
              run: runRef,
              cwd,
              allowTool: [],
              denyTool: [],
              json: outputOptions.json,
              quiet: outputOptions.quiet,
            },
            {
              kind: CLI_RUN_OPERATION_KINDS.CONTINUE,
              workflow: workflowKey,
              run: runRef,
            },
            true,
            false
          );
          return continuationExitCode;
        },
      }
    ),
    options.json === true,
    "import"
  );
  if (continuationExitCode !== undefined) {
    process.exit(continuationExitCode);
  }
});

registerUsageCommand(program, {
  usage: (options) =>
    handleHistoryCommand(
      usageCommand(options, { writeOut: (message) => console.log(message) }),
      options.json === true,
      "usage"
    ),
});

registerStatusCommand(program, {
  status: (options) =>
    handleHistoryCommand(
      statusCommand(options, {
        writeOut: (message) => console.log(message),
        writeErr: (message) => console.error(message),
      }),
      options.json === true,
      "status"
    ),
});

registerWaitCommand(program, {
  wait: (options) =>
    handleHistoryCommand(
      waitCommand(options, {
        writeOut: (message) => console.log(message),
        writeErr: (message) => console.error(message),
      }),
      options.json === true,
      "wait"
    ),
});

registerStepCommands(program, {
  edit: (file, options) =>
    handleStepCommand(
      prepareStepCommand(options).then((context) =>
        editStepCommand(file, options, context, {
          writeOut: (message) => console.log(message),
          writeErr: (message) => console.error(message),
        })
      ),
      options.json === true
    ),
  remove: (options) =>
    handleStepCommand(
      prepareStepCommand(options).then((context) =>
        removeStepCommand(options, context, {
          writeOut: (message) => console.log(message),
          writeErr: (message) => console.error(message),
        })
      ),
      options.json === true
    ),
  reorder: (options) =>
    handleStepCommand(
      prepareStepCommand(options).then((context) =>
        reorderStepsCommand(options, context, {
          writeOut: (message) => console.log(message),
          writeErr: (message) => console.error(message),
        })
      ),
      options.json === true
    ),
  acceptDefinition: (options) =>
    reviewRunDefinition(RUN_DEFINITION_DECISIONS.ACCEPT, options),
  restoreDefinition: (options) =>
    reviewRunDefinition(RUN_DEFINITION_DECISIONS.RESTORE, options),
});

function reviewRunDefinition(
  decision: RunDefinitionDecision,
  options: StepDefinitionReviewOptions
): Promise<void> {
  return handleStepCommand(
    prepareStepCommand(options).then((context) =>
      reviewRunDefinitionCommand(decision, options, context, {
        writeOut: (message) => console.log(message),
        writeErr: (message) => console.error(message),
      })
    ),
    options.json === true
  );
}

registerSecretCommands(program, {
  set: (name, options) =>
    handleSecretCommand(
      setSecretCommand(
        name,
        options,
        createCliSecretCommandDependencies(
          path.resolve(options.cwd ?? process.cwd())
        ),
        createSecretCommandIo()
      ),
      options.json === true
    ),
  list: (options) =>
    handleSecretCommand(
      listSecretsCommand(
        options,
        createCliSecretCommandDependencies(
          path.resolve(options.cwd ?? process.cwd())
        ),
        createSecretCommandIo()
      ),
      options.json === true
    ),
  remove: (name, options) =>
    handleSecretCommand(
      removeSecretCommand(
        name,
        options,
        createCliSecretCommandDependencies(
          path.resolve(options.cwd ?? process.cwd())
        ),
        createSecretCommandIo()
      ),
      options.json === true
    ),
  check: (file, options) =>
    handleSecretCommand(
      (async () => {
        Log.initializeCli(path.resolve(options.cwd ?? process.cwd()), false);
        return checkSecretsCommand(
          file,
          options,
          createCliSecretCommandDependencies(
            path.resolve(options.cwd ?? process.cwd())
          ),
          createSecretCommandIo()
        );
      })(),
      options.json === true
    ),
  trustSecretGrants: (file, options) =>
    handleSecretCommand(
      (async () => {
        Log.initializeCli(path.resolve(options.cwd ?? process.cwd()), false);
        return trustSecretGrantsCommand(
          file,
          options,
          createCliSecretCommandDependencies(
            path.resolve(options.cwd ?? process.cwd())
          ),
          createSecretCommandIo()
        );
      })(),
      options.json === true
    ),
});

registerLicenseCommands(program, {
  status: (options) =>
    runLicenseCommand(
      (dependencies) =>
        licenseStatusCommand(options, dependencies, createSecretCommandIo()),
      options.json === true
    ),
  activate: (options) =>
    runLicenseCommand((dependencies) =>
      activateLicenseCommand(options, dependencies, createSecretCommandIo())
    ),
  deactivate: (options) =>
    runLicenseCommand((dependencies) =>
      deactivateLicenseCommand(options, dependencies, createSecretCommandIo())
    ),
});

program
  .command("validate <file>")
  .description("Validate a prompt file without executing it")
  .option(
    "-H, --harness <harness>",
    "Analyze every AI consumer as this harness"
  )
  .option(
    "--all-installed-harnesses",
    "Analyze every AI consumer on each installed harness"
  )
  .option(
    "--strict [policy]",
    "Treat unknown workflow fields as errors; with a policy, also fail on compatibility warnings"
  )
  .option("--json", "Emit one versioned JSON result line")
  .action(async (file: string, options: ValidateCommandOptions) => {
    await validateCommand(file, options);
  });

program
  .command("about")
  .description(
    "Show this CLI's version, where it is installed, and other ctrlyoke installations on this machine"
  )
  .option("--json", "Emit one versioned JSON result line")
  .action(async (options: { json?: boolean }) => {
    await aboutCommand(
      version,
      resolvePackageRootFromEntry(__filename),
      options,
      (message) => console.log(message)
    );
  });

program
  .command("uninstall")
  .description(
    "Remove ctrlyoke's statusline from your harness settings before `npm uninstall -g ctrlyoke`"
  )
  .option("--json", "Emit one versioned JSON result line")
  .action(async (options: { json?: boolean }) => {
    configService.setUserBackend(createUserConfigBackend());
    process.exitCode = await uninstallCommand(
      resolvePackageRootFromEntry(__filename),
      options,
      (message) => console.log(message),
      (message) => console.error(chalk.yellow(message))
    );
  });

program
  .command("trust-external-roots")
  .description(
    "Review and approve this workspace's requested external file roots (permissions.trustedExternalRoots)"
  )
  .option("-d, --cwd <path>", "Working directory (default: current directory)")
  .option("-y, --yes", "Approve all pending roots without prompting")
  .action(async (options: TrustExternalRootsOptions) => {
    await trustExternalRootsCommand(options);
  });

program
  .command("trust-workflow-external-roots <file>")
  .description("Review and approve a workflow's requested trustedExternalRoots")
  .option("-d, --cwd <path>", "Working directory (default: current directory)")
  .option("-y, --yes", "Approve all pending roots without prompting")
  .action(async (file: string, options: TrustWorkflowExternalRootsOptions) => {
    await trustWorkflowExternalRootsCommand(file, options);
  });

program
  .command(TRUST_WORKSPACE_SETTINGS_COMMAND)
  .description(
    "Review this workspace's settings that choose a program to run (shell, hooks, MCP servers, harness flags, default scripts)"
  )
  .option("-d, --cwd <path>", "Working directory (default: current directory)")
  .option("-y, --yes", "Allow every listed value without prompting")
  .option("--all", "Also list values already allowed or denied")
  .action(async (options: TrustWorkspaceSettingsOptions) => {
    const workingDir = options.cwd ? path.resolve(options.cwd) : process.cwd();
    Log.initializeCli(workingDir, false);
    configService.setUserBackend(createUserConfigBackend());
    configService.setWorkspaceBackend(createWorkspaceConfigBackend(workingDir));
    process.exit(
      await trustWorkspaceSettingsCommand(
        workingDir,
        options,
        createCliTrustIo()
      )
    );
  });

program
  .command("commit")
  .description("Generate an AI-powered commit message and commit")
  .option("-m, --model <model>", "Override model for commit message generation")
  .option("-d, --cwd <path>", "Working directory (default: current directory)")
  .option(
    "--hint <text>",
    "Extra instructions or starting draft to guide the generated message"
  )
  .option(
    "--print-only",
    "Print the generated message to stdout without committing"
  )
  .option(
    "--all",
    "Stage all changes before committing (including unstaged and untracked files)"
  )
  .option("-y, --yes", "Skip confirmation prompt and commit automatically")
  .action(async (options: CommitCommandOptions) => {
    await commitCommand(options);
  });

void program.parseAsync().catch((error: unknown) => {
  reportCliError(error);
});

// ---- Types ----

type RunOptions = RunCommandOptions;

/**
 * The workflow-level harness and model a run reports in its header and
 * `--json` result, using the precedence execution applies: an explicit
 * `--harness`/`--model` flag, then the workflow's own `harness`/`model`, then
 * the settings defaults. Individual steps may still name their own harness.
 */
function resolveCliRunHarnessAndModel(
  workflow: PromptFile | undefined,
  defaultHarness: HarnessId
): { harness: HarnessId; model?: string } {
  const harness = workflow?.harness ?? defaultHarness;
  const model =
    workflow?.model ?? ConfigurationUtils.getModelForHarness(harness);
  return { harness, ...(model ? { model } : {}) };
}

function getCliReportingWorkflow(
  workflow: PromptFile | undefined,
  operation: CliRunOperation,
  options: RunCommandOptions | RerunOptions | AppendOptions | ContinueOptions
): Pick<PromptFile, "harness" | "model"> | undefined {
  if (operation.kind === CLI_RUN_OPERATION_KINDS.RUN) {
    if (!workflow) {
      return options.harness || options.model
        ? {
            ...(options.harness
              ? { harness: options.harness as HarnessId }
              : {}),
            ...(options.model ? { model: options.model } : {}),
          }
        : undefined;
    }
    return {
      ...workflow,
      ...(options.harness ? { harness: options.harness as HarnessId } : {}),
      ...(options.model ? { model: options.model } : {}),
    };
  }

  if (!workflow) {
    return undefined;
  }

  // Rerun's harness/model flags are workflow-scoped. Append's harness flag
  // remains specific to the appended steps.
  return {
    ...workflow,
    ...(operation.kind === CLI_RUN_OPERATION_KINDS.RERUN && options.harness
      ? { harness: options.harness as HarnessId }
      : {}),
    ...(operation.kind === CLI_RUN_OPERATION_KINDS.RERUN && options.model
      ? { model: options.model }
      : {}),
  };
}

interface ValidateCommandOptions {
  harness?: string;
  allInstalledHarnesses?: boolean;
  strict?: string | boolean;
  json?: boolean;
}

type CliRunOperation =
  | { kind: typeof CLI_RUN_OPERATION_KINDS.RUN }
  | {
      kind: typeof CLI_RUN_OPERATION_KINDS.RERUN;
      workflow: string;
      from?: string;
    }
  | {
      kind: typeof CLI_RUN_OPERATION_KINDS.APPEND;
      workflow: string;
      run: string;
      file?: string;
    }
  | {
      kind: typeof CLI_RUN_OPERATION_KINDS.CONTINUE;
      workflow: string;
      run: string;
    };

/**
 * Report workflow steps whose interactive request will be clamped because the
 * CLI host cannot provide a PTY. SettingsPropertyResolver performs the actual clamp;
 * this is only the user-facing aggregate diagnostic.
 */
function warnAboutClampedInteractiveSteps(
  workflow: PromptFile,
  hostCanProvidePty: boolean
): void {
  if (hostCanProvidePty) {
    return;
  }

  // Mirror SettingsPropertyResolver's three-tier precedence without its clamp, which is
  // already active by the time this diagnostic runs and would report nothing.
  const settingsMode = ConfigurationUtils.getCliExecutionMode();
  const downgradedSteps = (workflow.steps ?? [])
    .map((step, index) => ({ step, index }))
    .filter(
      ({ step }) =>
        isExecutionStep(step) &&
        (step.executionMode ?? workflow.executionMode ?? settingsMode) ===
          EXECUTION_MODES.INTERACTIVE
    )
    .map(({ step, index }) => step.name?.trim() || `step ${index + 1}`);

  if (downgradedSteps.length === 0) {
    return;
  }

  Log.warn(
    `[Cli] CLI cannot provide an interactive PTY; downgraded step(s) to headless: ${downgradedSteps.join(", ")}`
  );
}

// ---- Commands ----

async function rerunCommand(options: RerunOptions): Promise<void> {
  await runCommand(undefined, options, {
    kind: CLI_RUN_OPERATION_KINDS.RERUN,
    workflow: options.workflow,
    from: options.from,
  });
}

async function appendCommand(
  file: string | undefined,
  options: AppendOptions
): Promise<void> {
  await runCommand(file, options, {
    kind: CLI_RUN_OPERATION_KINDS.APPEND,
    workflow: options.workflow,
    run: options.run,
    file,
  });
}

async function continueCommand(options: ContinueOptions): Promise<void> {
  await runCommand(undefined, options, {
    kind: CLI_RUN_OPERATION_KINDS.CONTINUE,
    workflow: options.workflow,
    run: options.run,
  });
}

async function runCommand(
  file: string | undefined,
  options: RunOptions | RerunOptions | AppendOptions | ContinueOptions,
  operation: CliRunOperation = { kind: CLI_RUN_OPERATION_KINDS.RUN },
  returnExitCode = false,
  emitJsonResult = true
): Promise<number | undefined> {
  const reportRunUsageError = (error: unknown): void => {
    if (returnExitCode) {
      throw error;
    }
    reportCliError(error, {
      json: options.json === true,
      envelope: (message) =>
        buildCliJsonResult({
          workspaceRoot: options.cwd ?? process.cwd(),
          workflowFileReference: file,
          error: message,
        }),
    });
  };
  if (
    options.child !== undefined &&
    operation.kind !== CLI_RUN_OPERATION_KINDS.APPEND &&
    operation.kind !== CLI_RUN_OPERATION_KINDS.CONTINUE
  ) {
    reportRunUsageError(
      new CliUsageError(new ChildRunDirectActionError().message)
    );
  }
  if (
    operation.kind === CLI_RUN_OPERATION_KINDS.RUN &&
    (options as RunOptions).run !== undefined
  ) {
    reportRunUsageError(
      new CliUsageError("Use `ctrlyoke continue` to continue a run")
    );
  }
  if (
    operation.kind === CLI_RUN_OPERATION_KINDS.RUN &&
    options.sessionId !== undefined &&
    options.resumeSession === false
  ) {
    reportRunUsageError(
      new CliUsageError("--session-id cannot be used with --no-resume-session")
    );
  }
  if (options.harness !== undefined) {
    try {
      assertHarnessId(options.harness);
    } catch (error) {
      reportRunUsageError(error);
    }
  }

  CliTerminalFormatter.setColorEnabled(options.color !== false);

  if (
    (operation.kind === CLI_RUN_OPERATION_KINDS.RUN ||
      operation.kind === CLI_RUN_OPERATION_KINDS.APPEND) &&
    !file &&
    !options.prompt
  ) {
    reportRunUsageError(
      new CliUsageError("Provide a file argument or --prompt <text>")
    );
  }
  if (
    (operation.kind === CLI_RUN_OPERATION_KINDS.RUN ||
      operation.kind === CLI_RUN_OPERATION_KINDS.APPEND) &&
    file &&
    options.prompt
  ) {
    reportRunUsageError(
      new CliUsageError("--prompt cannot be used together with a file argument")
    );
  }

  const resolvedFile = file ? resolveCliFileArgument(file) : undefined;
  const workingDir = options.cwd ?? process.cwd();

  // Running a workflow is an explicit choice to use ctrlyoke here, so it
  // initializes without the VS Code dashboard's "Initialize ctrlyoke here?"
  // prompt. This also redirects all Log.* output to
  // .ctrlyoke/logs/ctrlyoke-cli-<timestamp>.log, so it must come before any
  // component code that logs, or diagnostics pollute the terminal output.
  await WorkspaceInitializer.initializeForCli(workingDir, !!options.verbose);

  // Host capability is physical (TTYs); execution-mode flags are workflow overrides.
  const {
    executionMode,
    hostCanProvidePty,
    supportsConcurrentInteractiveSessions,
  } = resolveCliExecutionMode(!!process.stdout.isTTY, !!process.stdin.isTTY);

  const config: ResolvedCliConfig = {
    model: options.model,
    cwd: workingDir,
    vars: options.var || {},
    verbose: options.verbose ?? false,
    quiet: options.quiet ?? false,
    json: options.json ?? false,
    cliExecutionMode: executionMode,
  };

  // Initialize config service with file-based backends so that settings from
  // ~/.ctrlyoke/settings.json and <workspace>/.ctrlyoke/settings.json are
  // resolved before applying the CLI overlay below.
  const userBackend = createUserConfigBackend();
  const workspaceBackend = createWorkspaceConfigBackend(workingDir);
  configService.setUserBackend(userBackend);
  configService.setWorkspaceBackend(workspaceBackend);

  // Build CLI overlay from explicitly provided flags only (not Commander defaults).
  const overlay: PartialCtrlYokeSettings = {};
  // Keep the TTY-derived mode at settings tier as the default. Explicit mode
  // flags are applied to the workflow after it has loaded.
  overlay.defaults = { ...overlay.defaults, executionMode };
  if (options.timeout !== undefined || options.scriptTimeout !== undefined) {
    overlay.execution = {
      ...(options.timeout !== undefined && {
        maxPromptTimeoutSec: options.timeout,
      }),
      ...(options.scriptTimeout !== undefined && {
        scriptTimeoutSec: options.scriptTimeout,
      }),
    };
  }
  configService.setCliOverlay(overlay);

  // Run history is a startup-frozen resource. Initialize it only for the
  // execution/continuation command family; validate and commit have separate
  // lightweight bootstraps and must not create project state.
  const runHistoryLocation = configService.get("storage").runHistoryLocation;
  if (
    !isRunHistoryLocationInitialized() ||
    getFrozenRunHistoryLocation() !== runHistoryLocation
  ) {
    initializeRunHistoryLocation(runHistoryLocation);
  }
  const gitToplevel = await repoToplevel(workingDir);
  const stateHomeWarning = getStateHomeWarning(
    ctrlyokeStateHome(),
    [workingDir],
    gitToplevel ? [gitToplevel] : []
  );
  if (stateHomeWarning) {
    Log.warn(`[Cli] ctrlyoke: ${stateHomeWarning}`);
  }
  await new ProjectStateRegistry().initialize(
    workingDir,
    gitToplevel ?? undefined
  );

  // Workspace-scope external file roots (permissions.trustedExternalRoots)
  // need a decision before anything runs — see
  // dev/implemented/ALLOWED_EXTERNAL_FILE_ROOTS_PLAN.md. User-scope roots
  // need no such gate (the user already approved them by editing their own
  // settings).
  await exitUnlessTrustDecided(
    workspaceExternalRootsTrustRequest(workingDir),
    options.json === true,
    workingDir
  );

  // Workspace settings that choose programs or widen agent folder access
  // need a decision before the workflow loads, because loading copies
  // settings defaults into the run.
  const workspaceSettingsExitCode = await ensureWorkspaceSettingsDecided(
    workingDir,
    createCliTrustIo()
  );
  if (workspaceSettingsExitCode !== undefined) {
    if (options.json) {
      process.stdout.write(
        JSON.stringify(
          buildCliJsonResult({
            workspaceRoot: workingDir,
            error: `Run \`ctrlyoke ${TRUST_WORKSPACE_SETTINGS_COMMAND}\` to review them.`,
          })
        ) + "\n"
      );
    }
    if (returnExitCode) {
      process.exitCode = workspaceSettingsExitCode;
      return workspaceSettingsExitCode;
    }
    process.exit(workspaceSettingsExitCode);
  }

  const platform = new NodePlatformAdapter(config);
  const userFeedbackSink = new ConsoleUserFeedbackSink();
  const factory = new IntegrationFactory(platform, userFeedbackSink);
  // The default harness used only when neither a step nor the workflow names
  // one. `run --harness` is applied to the workflow after it loads, so the
  // default needs no detection then.
  if (!options.harness) {
    await IntegrationFactory.detectDefaultHarness();
  }
  const harness = ConfigurationUtils.getIntegrationMode();

  if (
    operation.kind === CLI_RUN_OPERATION_KINDS.RUN &&
    isRunCommandOptions(options) &&
    options.dryRun
  ) {
    await dryRunCommand(
      resolvedFile,
      options,
      config,
      harness,
      workingDir,
      hostCanProvidePty,
      supportsConcurrentInteractiveSessions,
      platform,
      factory,
      userFeedbackSink
    );
    return;
  }

  if (
    (operation.kind === CLI_RUN_OPERATION_KINDS.CONTINUE ||
      operation.kind === CLI_RUN_OPERATION_KINDS.APPEND) &&
    (options as ContinueOptions | AppendOptions).dryRun
  ) {
    const lineageRepository = new WorkflowLineageRepository();
    const exitCode = await runContinueDryRun({
      command:
        operation.kind === CLI_RUN_OPERATION_KINDS.APPEND
          ? CONTINUE_PREVIEW_COMMANDS.APPEND
          : CONTINUE_PREVIEW_COMMANDS.CONTINUE,
      workspaceRoot: workingDir,
      workflow: operation.workflow,
      run: operation.run,
      child: options.child,
      json: options.json === true,
      defaultHarness: harness,
      observer: cliRunnerHostIdentity,
      loadAppendedSteps:
        operation.kind === CLI_RUN_OPERATION_KINDS.APPEND
          ? (address) =>
              loadAppendTail(
                operation,
                options as AppendOptions,
                workingDir,
                platform,
                userFeedbackSink,
                address,
                lineageRepository
              )
          : undefined,
    }).catch((error: unknown) => {
      reportRunUsageError(error);
      return CLI_USAGE_EXIT_CODE;
    });
    if (returnExitCode) {
      process.exitCode = exitCode;
      return exitCode;
    }
    process.exit(exitCode);
  }

  if (options.verbose && !options.json) {
    console.log(
      chalk.dim(
        `[verbose] Execution mode: ${executionMode} (TTY: stdout=${!!process.stdout.isTTY} stdin=${!!process.stdin.isTTY})`
      )
    );
    console.log(chalk.dim(`[verbose] Workspace root: ${workingDir}`));
    const varEntries = Object.entries(config.vars);
    if (varEntries.length > 0) {
      console.log(
        chalk.dim(
          `[verbose] Vars: ${varEntries.map(([k, v]) => `${k}=${v}`).join(", ")}`
        )
      );
    }
  }

  // Printed once the workflow is loaded, because the harness and model it
  // names come from the workflow file itself, not only from CLI flags.
  let runHeaderPrinted = false;
  const printRunHeader = (): void => {
    if (runHeaderPrinted) {
      return;
    }
    runHeaderPrinted = true;
    const { harness: runHarness, model: runModel } =
      resolveCliRunHarnessAndModel(
        getCliReportingWorkflow(
          instance.promptQueue.getWorkflowFile(),
          operation,
          options
        ),
        harness
      );
    if (options.verbose && !options.json) {
      console.log(chalk.dim(`[verbose] Harness: ${runHarness}`));
      if (runModel) {
        console.log(chalk.dim(`[verbose] Model: ${runModel}`));
      }
    }
    if (options.quiet || options.json) {
      return;
    }
    if (executionMode === EXECUTION_MODES.INTERACTIVE) {
      // ctrlyoke header minimal so it doesn't clutter the user's session.
      console.log(
        chalk.dim(
          `ctrlyoke v${version} — starting ${chalk.yellow(runHarness)} in interactive mode…`
        )
      );
      console.log();
    } else {
      console.log(chalk.bold(`ctrlyoke CLI v${version}`));
      console.log(chalk.dim("━".repeat(52)));
      console.log();
      console.log(
        `Running: ${chalk.cyan(
          formatCliRunHeaderLabel({
            addressed: operation.kind !== CLI_RUN_OPERATION_KINDS.RUN,
            workflowName: instance.promptQueue.getWorkflowFile().name,
            workflowKey: instance.promptQueue.getState().workflowKey,
            runRef: instance.promptQueue.getState().runRef,
            resolvedFile,
            inlinePrompt: Boolean(options.prompt),
            fileBasename: path.basename,
          })
        )}`
      );
      console.log(
        `Harness: ${chalk.yellow(runHarness)}${runModel ? chalk.dim(" (" + runModel + ")") : ""}`
      );
      console.log(chalk.dim("─".repeat(52)));
    }
  };

  // Create a cached detector integration (pre-marked as ready, used for pre-flight checks)
  const detectorIntegration = factory.createForExecution(harness);

  const instanceDependencies = {
    platform,
    integrationFactory: factory,
    detectorIntegration,
    workspaceFolderPath: workingDir,
    hostCanProvidePty,
    supportsConcurrentInteractiveSessions,
    userFeedbackSink,
    runnerHostIdentity: cliRunnerHostIdentity,
    workflowSessionIdFromOverride: options.sessionId !== undefined,
    cliVarOverrides: config.vars,
    readHarnessQuota: (harnessId: HarnessId) =>
      readStoredHarnessQuota(harnessId),
  };
  let subWorkflowLauncher: SubWorkflowLauncher;
  let registerChildProgressReporter = (
    _child: WorkflowInstance
  ): { dispose(): void } | undefined => undefined;
  // A child's progress subscriptions end when the launcher releases it (its
  // `done` settled), not when the root run ends.
  const childProgressReports = new Map<
    SubWorkflowInstance,
    { dispose(): void }
  >();
  subWorkflowLauncher = new SubWorkflowLauncher(
    (options) => {
      const child = createCliSubWorkflowInstance(
        instanceDependencies,
        options,
        subWorkflowLauncher
      );
      const report = registerChildProgressReporter(child);
      if (report) childProgressReports.set(child, report);
      return child;
    },
    (child) => {
      childProgressReports.get(child)?.dispose();
      childProgressReports.delete(child);
    }
  );
  const instance = createCliWorkflowInstance(instanceDependencies, {
    subWorkflowHost: subWorkflowLauncher,
  });
  // `--wait-for-quota` is this invocation's only; it never touches usage-guard settings.
  instance.setWaitForQuota(options.waitForQuota === true);

  // Stream output to the terminal as events arrive. Subscriptions go on the
  // instance (not detectorIntegration) because WorkflowInstance creates a fresh
  // execution integration via the factory and forwards events from it.
  // The run-level mode does not decide this: an interactive run still has
  // headless steps (a step's own `executionMode` wins), scripts, statuses and
  // verdicts. Only an interactive attempt's harness output is left out, since
  // its TUI already shows it, and anything rendered while a TUI owns the
  // terminal waits for that TUI to exit.
  let releaseLiveOutputState = (): void => {};
  if (!options.quiet && !options.json) {
    const outputGate = new CliTerminalOutputGate(
      inheritedTerminalOwnership,
      (deferredCount) =>
        CliTerminalFormatter.renderTerminalReturned(deferredCount)
    );
    const reporter = new CliRunProgressReporter(outputGate);
    // `--model` applies to the root workflow only; harness defaults are the
    // same settings default for every run (D11).
    reporter.subscribeRoot(instance, { harness, model: config.model });
    registerChildProgressReporter = (child) =>
      reporter.subscribeChild(child, { harness });
    releaseLiveOutputState = () => reporter.release();
  }

  // Runner-lock acquire/heartbeat/release is owned entirely by
  // WorkflowInstance.startWorkflowExecution (single owner across CLI and
  // extension — see WorkflowLockManager). The CLI no longer duplicates it here.

  // shutdown() requests a stop and waits for the execution to settle, which
  // guarantees the runner lock has been released before exit.
  let interrupted = false;
  const waitAbort = new AbortController();
  const triggerGracefulShutdown = installTwoStageShutdown({
    signals: process,
    signalNames: [
      PROCESS_SIGNALS.INTERRUPT,
      PROCESS_SIGNALS.TERMINATE,
      PROCESS_SIGNALS.HANGUP,
    ],
    exit: process.exit,
    timers: defaultShutdownTimers,
    isInteractive: false,
    countRunningWorkflows: () => {
      const state = instance.getSummary().executionState;
      return state === EXECUTION_STATES.RUNNING ||
        state === EXECUTION_STATES.PAUSING
        ? 1
        : 0;
    },
    dispose: async () => {
      await instance.shutdown();
      await disposeCliRunTreeLockHosts();
      // Flush any pending retry aggregate so an interrupted run still reports
      // the attempts it made. Idempotent with normal/error exit paths.
      releaseLiveOutputState();
    },
    deadlineMs: 5000,
    confirmationMessage: () => "",
    shutdownMessage: () => "\n\nInterrupted. Stopping workflow...",
    forceMessage: "Force quitting.",
    timeoutMessage: () => "Workflow shutdown timed out.",
    onMessage: (message) => {
      if (!options.quiet && !options.json) {
        console.log(chalk.yellow(message));
      }
    },
    exitCodeForSignal: () => CLI_INTERRUPTED_EXIT_CODE,
    successExitCode: CLI_INTERRUPTED_EXIT_CODE,
    timeoutExitCode: CLI_INTERRUPTED_EXIT_CODE,
    exitOnSuccess: false,
    onShutdownStarted: () => {
      interrupted = true;
      waitAbort.abort();
    },
  });
  stopWorkflowOnClosedPipe(process.stdout, triggerGracefulShutdown);
  stopWorkflowOnClosedPipe(process.stderr, triggerGracefulShutdown);

  try {
    if (operation.kind === CLI_RUN_OPERATION_KINDS.RUN) {
      // Run file-based pre-dispatch checks before loadPromptFile creates a
      // persisted draft lineage. Keep the checks in the same order as the
      // normal run path; loading below still owns defaults and working-file
      // creation once all refusals have passed.
      let preflightWorkflow:
        Awaited<ReturnType<PromptFileParser["parsePromptFile"]>> | undefined;
      const overrides = buildCliPropertyOverrides(options, harness);
      if (!options.prompt && resolvedFile) {
        const preflightParser = new PromptFileParser(
          platform,
          userFeedbackSink
        );
        preflightWorkflow = await preflightParser.parsePromptFile(resolvedFile);
        if (preflightWorkflow) {
          await exitUnlessTrustDecided(
            workflowExternalRootsTrustRequest(
              preflightWorkflow,
              workingDir,
              resolvedFile
            ),
            options.json === true,
            workingDir
          );
          mergeCliVarsIntoWorkflow(preflightWorkflow, config.vars);
          await exitUnlessTrustDecided(
            secretGrantsTrustRequest(
              preflightWorkflow,
              workingDir,
              resolvedFile
            ),
            options.json === true,
            workingDir
          );
          applyCliPropertyOverrides(
            structuredClone(preflightWorkflow),
            overrides
          );
        }
      }

      if (options.prompt) {
        instance.loadPromptString(options.prompt);
      } else {
        const loaded = await instance.loadPromptFile(
          resolvedFile!,
          preflightWorkflow
        );
        if (!loaded) {
          throw new Error(`Failed to load workflow file: ${resolvedFile}`);
        }
      }

      const workflow = instance.promptQueue.getWorkflowFile();
      const notices = applyCliPropertyOverrides(workflow, overrides);
      for (const key of Object.keys(overrides.workflow) as Array<
        keyof typeof overrides.workflow
      >) {
        instance.promptQueue.updateWorkflowProperty(key, workflow[key]);
      }
      if (Object.keys(overrides.workflow).length > 0) {
        await instance.promptQueue.updateWorkingFile(true);
      }
      if (!options.quiet && !options.json) {
        for (const notice of notices) console.log(chalk.yellow(notice));
      }

      printRunHeader();
      warnAboutClampedInteractiveSteps(
        instance.promptQueue.getWorkflowFile(),
        hostCanProvidePty
      );

      // Merge CLI --var flags into the workflow's vars (CLI vars take highest precedence).
      // This must happen after loading so the workflow's own vars: defaults are already set.
      if (Object.keys(config.vars).length > 0) {
        const workflowFile = instance.promptQueue.getWorkflowFile();
        mergeCliVarsIntoWorkflow(workflowFile, config.vars);
        await warnUnusedCliVariables(
          workflowFile,
          config.vars,
          resolvedFile,
          platform
        );
        instance.promptQueue.updateWorkflowProperty("vars", workflowFile.vars);
        await instance.promptQueue.updateWorkingFile(true);
      }

      if (interrupted) {
        await instance.stop();
      } else {
        await instance.executeLoadedPromptFile();
      }
    } else {
      if (interrupted) {
        await instance.stop();
      } else {
        await executeAddressedCliOperation(
          operation,
          options,
          workingDir,
          platform,
          instance,
          hostCanProvidePty,
          userFeedbackSink,
          printRunHeader
        );
      }
    }

    await waitForUsageGuardResumes({
      getState: () => instance.promptQueue.getState(),
      resume: () => instance.resume(undefined, undefined, { automatic: true }),
      signal: waitAbort.signal,
      announce: (reason) => {
        // stdout is the JSON document under `--json`, and `--quiet` asks for
        // silence there, so a wait is announced on stderr in those modes.
        const toStdout = !options.quiet && !options.json;
        const write = (line: string): void =>
          toStdout ? console.log(line) : console.error(line);
        CliTerminalFormatter.renderPauseReason(reason, write);
        write(
          `Will resume at ${new Date(reason.resumeAt!).toISOString()} (Ctrl+C leaves the run paused).`
        );
      },
    });
    releaseLiveOutputState();
    await disposeCliRunTreeLockHosts();

    const state = instance.promptQueue.getState();
    const schemaRefusal = runStateRefusals.first();
    let exitCode = applyRunStateRefusal(
      getExitCode(state, instance.promptQueue.getFinalStepRuntime()),
      schemaRefusal
    );
    // Once the CLI has accepted an interrupt, completion belongs to the
    // interrupted-run path even when no run identity or terminal state exists.
    if (interrupted) {
      exitCode = CLI_INTERRUPTED_EXIT_CODE;
    }
    const completed = exitCode === 0;
    const runAddress = instance.getRunAddress();
    // Warnings are best effort: a read failure must never change how the run reports.
    const warnings = runAddress
      ? await instance
          .getOutputHistoryManager()
          .findRunWarnings(
            instance.getOutputHistoryManager().getHistoryFilePath(runAddress)
          )
          .catch(() => [])
      : [];
    // Only a failed run reads the quota store, and a read failure must never
    // change how the run reports.
    // The run's own harness (flag, then workflow, then settings), not the
    // settings default: a Codex limit under a Claude default must be recognized.
    const reportingProperties = resolveCliRunHarnessAndModel(
      getCliReportingWorkflow(
        instance.promptQueue.getWorkflowFile(),
        operation,
        options
      ),
      harness
    );
    const runHarness = reportingProperties.harness;
    const failureHarness =
      selectQueueRunEndFailure(
        state,
        instance.promptQueue.getFinalStepRuntime(),
        runHarness,
        instance.promptQueue.getWorkflowFile().finalStep
      )?.harnessId ?? runHarness;
    const storedQuota = completed
      ? undefined
      : await readStoredHarnessQuota(
          isHarnessId(failureHarness) ? failureHarness : runHarness
        ).catch(() => undefined);

    if (options.json) {
      const promptFile = instance.promptQueue.getWorkflowFile();
      const resolvedOutput = await resolveCliJsonOutputProjection(
        instance,
        state,
        workingDir
      );
      const result = buildCliJsonResult({
        state,
        child: options.child,
        childPath: instance.getRunAddress()?.child,
        workflowKey: instance.getRunAddress()?.workflowKey,
        runRef: instance.getRunAddress()?.runRef,
        promptFile,
        ...reportingProperties,
        workflowFileReference: file,
        workspaceRoot: workingDir,
        outputProjection: resolvedOutput?.projection,
        subWorkflowLevels: resolvedOutput?.subWorkflowLevels,
        finalStepRuntime: instance.promptQueue.getFinalStepRuntime(),
        storedQuota,
        warnings,
      });
      if (emitJsonResult) {
        process.stdout.write(JSON.stringify(result) + "\n");
      }
    } else if (!options.quiet) {
      // In interactive mode the AI CLI TUI may leave the terminal with a hidden
      // cursor or stale attributes when killed. Reset before printing the summary.
      if (executionMode === EXECUTION_MODES.INTERACTIVE) {
        process.stdout.write("\x1b[?25h\x1b[0m\r\n");
      }
      console.log();
      console.log(chalk.dim("━".repeat(52)));
      if (completed) {
        console.log(chalk.green("✓ Workflow completed successfully"));
        CliTerminalFormatter.renderRunWarnings(warnings);
      } else if (state.stopReason) {
        CliTerminalFormatter.renderGuardrailStopReason(state.stopReason);
      } else if (state.pauseReason) {
        CliTerminalFormatter.renderPauseReason(state.pauseReason);
      } else {
        console.log(chalk.red("✗ Workflow ended: " + state.status));
      }
      const workflowFile =
        instance.promptQueue.getWorkflowFile() as WorkingFile;
      CliTerminalFormatter.renderRunSummary(
        state.runRef,
        state.tokenTotals,
        projectWorktreeRuntime(workflowFile._runtime?.worktree)
      );
      if (!completed) {
        CliTerminalFormatter.renderRunEndReason(
          deriveCliRunEndReason(
            {
              workflowKey: instance.getRunAddress()?.workflowKey,
              runRef: instance.getRunAddress()?.runRef,
              finalStepRuntime: instance.promptQueue.getFinalStepRuntime(),
              harness: runHarness,
              promptFile: instance.promptQueue.getWorkflowFile(),
              storedQuota,
            },
            state
          )
        );
      }
    }
    if (!completed && schemaRefusal) {
      // stderr in every mode: `--json` stdout stays one JSON document.
      console.error(chalk.red("Error: " + schemaRefusal.message));
    } else if (!completed) {
      const failureMessage =
        state.stopReason?.message ??
        state.results.find((result) => result?.status === STEP_STATUS.FAILED)
          ?.error ??
        state.steps.find((step) => step._runtime?.failureMessage)?._runtime
          ?.failureMessage;
      if (failureMessage) {
        // The final summary owns CLI failure output; executor feedback toasts
        // are reserved for non-stopping events.
        console.error(chalk.red("Error: " + failureMessage));
      }
    }

    if (returnExitCode) {
      process.exitCode = exitCode;
      return exitCode;
    }
    process.exit(exitCode);
  } catch (err) {
    releaseLiveOutputState();
    await disposeCliRunTreeLockHosts();
    reportCliError(err, {
      json: options.json && emitJsonResult,
      ...(returnExitCode
        ? { exit: (code: number) => (process.exitCode = code) }
        : {}),
      envelope: (message) => {
        const state = instance.getQueueState();
        return buildCliJsonResult({
          state: undefined,
          child: options.child,
          promptFile: instance.promptQueue.getWorkflowFile(),
          ...resolveCliRunHarnessAndModel(
            getCliReportingWorkflow(
              instance.promptQueue.getWorkflowFile(),
              operation,
              options
            ),
            harness
          ),
          workflowFileReference: file,
          workspaceRoot: workingDir,
          workflowKey:
            instance.getRunAddress()?.workflowKey ?? state.workflowKey,
          runRef: instance.getRunAddress()?.runRef ?? state.runRef,
          error: message,
        });
      },
    });
    if (returnExitCode) {
      return err instanceof CliUsageError ? err.exitCode : CLI_USAGE_EXIT_CODE;
    }
  }
}

/**
 * Run a history or status command. Their output is commonly piped into `head`
 * or `grep -m`, so a reader closing stdout early ends the command quietly.
 */
function handleHistoryCommand(
  operation: Promise<void>,
  json = false,
  command = "history"
): Promise<void> {
  exitQuietlyOnClosedPipe();
  return operation.catch((error: unknown) => {
    if (isClosedPipeError(error)) process.exit(CLI_CLOSED_PIPE_EXIT_CODE);
    reportCliError(error, { json, command });
  });
}

function createHistoryCommandIo(): HistoryCommandIo {
  return {
    writeOut: (message) => console.log(message),
    writeErr: (message) => console.error(chalk.yellow(message)),
    isInteractive: !!process.stdin.isTTY && !!process.stdout.isTTY,
    confirm: confirmYesNo,
  };
}

function createHistoryInspectionCommandIo(): HistoryInspectionCommandIo {
  return {
    writeOut: (message) => console.log(message),
    writeErr: (message) => console.error(message),
    writeErrProgress: (message) => process.stderr.write(message),
    isErrTty: !!process.stderr.isTTY,
  };
}

function handleStepCommand(
  operation: Promise<void>,
  json: boolean
): Promise<void> {
  return operation.catch((error: unknown) => {
    if (json) {
      reportCliError(error, {
        json: true,
        envelope: (redacted) => ({
          schemaVersion: 1,
          success: false,
          error: redacted,
        }),
      });
    } else {
      reportCliError(error);
    }
  });
}

async function prepareStepCommand(
  options:
    | StepEditOptions
    | StepRemoveOptions
    | StepReorderOptions
    | StepDefinitionReviewOptions
) {
  const workspace = await bootstrapCliWorkspace(options);
  return createStepCommandContext(
    workspace.workspaceRoot,
    cliRunnerHostIdentity
  );
}

/** Runs a `license` command on the shared secret store, then releases it. */
function runLicenseCommand(
  command: (dependencies: LicenseCommandDependencies) => Promise<void>,
  json = false
): Promise<void> {
  const dependencies = createCliLicenseCommandDependencies();
  return handleSecretCommand(
    command(dependencies).finally(() => dependencies.dispose()),
    json
  );
}

function handleSecretCommand(
  operation: Promise<void | number>,
  json = false
): Promise<void> {
  return operation
    .then((exitCode) => {
      if (typeof exitCode === "number") {
        process.exit(exitCode);
      }
    })
    .catch((error: unknown) => {
      reportCliError(error, { json });
    });
}

/** A `type: workflow` step that names its child by file path (D13). */
function isFileSubWorkflowStep(value: unknown): value is SubWorkflowFileStep {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === STEP_TYPES.WORKFLOW &&
    "workflow" in value &&
    typeof value.workflow === "string"
  );
}

/** Every string in a parsed workflow, for finding `{{name}}` placeholders. */
function collectStringValues(value: unknown, texts: string[]): void {
  if (typeof value === "string") texts.push(value);
  else if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, texts);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectStringValues(item, texts);
  }
}

/**
 * Warn about each `--var` no workflow field references. `--var` also reaches
 * every file child (D11), so the text of each `type: workflow` file child
 * reachable from the root counts. Best effort: a child that cannot be
 * resolved, read or parsed is skipped, because the run reports it.
 */
async function warnUnusedCliVariables(
  workflow: PromptFile,
  vars: Record<string, string>,
  sourceDefinitionPath: string | undefined,
  platform: NodePlatformAdapter
): Promise<void> {
  if (Object.keys(vars).length === 0) return;
  const texts: string[] = [];
  const parser = new PromptFileParser(platform);
  collectStringValues(workflow, texts);
  if (sourceDefinitionPath) {
    const resolver = new PromptFileResolver({
      workspaceRoot: platform.getWorkspaceRoot(),
      namedRoots: platform.getNamedWorkspaceRoots(),
      trustedRoots: platform.getWorkspaceRoots(),
      approvedExternalRoots: platform.getApprovedExternalFileRoots(
        platform.getWorkspaceRoot()
      ),
    });
    const resolvePromptReferences = async (
      value: unknown,
      definitionPath: string
    ): Promise<void> => {
      if (typeof value === "string") {
        if (!resolver.looksLikePromptFilePath(value)) return;
        const resolved = await resolver.resolve(value, definitionPath);
        if (resolved.status === PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED) {
          texts.push(resolved.content);
        }
      } else if (Array.isArray(value)) {
        await Promise.all(
          value.map((item) => resolvePromptReferences(item, definitionPath))
        );
      } else if (value && typeof value === "object") {
        await Promise.all(
          Object.values(value).map((item) =>
            resolvePromptReferences(item, definitionPath)
          )
        );
      }
    };
    await resolvePromptReferences(workflow, sourceDefinitionPath);

    // A file may be reached twice (and may name an ancestor): visit it once.
    const visited = new Set<string>([path.resolve(sourceDefinitionPath)]);
    const visitFileChildren = async (
      value: unknown,
      definitionPath: string
    ): Promise<void> => {
      if (Array.isArray(value)) {
        for (const item of value) await visitFileChildren(item, definitionPath);
        return;
      }
      if (!value || typeof value !== "object") return;
      if (isFileSubWorkflowStep(value)) {
        await visitChildFile(value.workflow, definitionPath);
        return;
      }
      for (const item of Object.values(value)) {
        await visitFileChildren(item, definitionPath);
      }
    };
    const visitChildFile = async (
      workflowPath: string,
      definitionPath: string
    ): Promise<void> => {
      try {
        const resolution = await resolveSubWorkflowReference(
          workflowPath,
          resolver,
          definitionPath
        );
        if (!resolution.ok) return;
        const childPath = path.resolve(resolution.path);
        if (visited.has(childPath)) return;
        visited.add(childPath);
        const child = await parser.parsePromptFile(childPath);
        if (!child) return;
        collectStringValues(child, texts);
        await resolvePromptReferences(child, childPath);
        await visitFileChildren(child, childPath);
      } catch {
        // Best effort: the run reports an unusable child itself.
      }
    };
    await visitFileChildren(workflow, sourceDefinitionPath);
  }
  // Workflow loading resolves referenced prompt files into their text before
  // this check. Include the same effective settings defaults used by execution.
  collectStringValues(SettingsPropertyResolver.createContext().defaults, texts);
  collectStringValues(
    {
      endCondition: ConfigurationUtils.getDefaultEndCondition(),
      preCondition: ConfigurationUtils.getDefaultPreCondition(),
      worktree: ConfigurationUtils.getDefaultWorktree(),
    },
    texts
  );
  const referenced = new Set(
    texts.flatMap((text) =>
      findVariablePlaceholders(text).map(({ name }) => name)
    )
  );
  for (const name of Object.keys(vars)) {
    if (!referenced.has(name)) {
      console.error(
        `Warning: --var ${name}=... is unused; no workflow field references {{${name}}}.`
      );
    }
  }
}

/**
 * Run one of the `run` family's trust gates: ask in a terminal, or exit 2
 * when there is none (see {@link ensureCliTrustDecided}).
 */
async function exitUnlessTrustDecided(
  request: CliTrustRequest,
  json = false,
  workspaceRoot = process.cwd()
): Promise<void> {
  const exitCode = await ensureCliTrustDecided(request, createCliTrustIo());
  if (exitCode !== undefined) {
    if (json) {
      process.stdout.write(
        JSON.stringify(
          buildCliJsonResult({
            workspaceRoot,
            error: `Run \`${request.reviewCommand}\` to review them.`,
          })
        ) + "\n"
      );
    }
    process.exit(exitCode);
  }
}

/** Shown in a review command when the run has no workflow file to name. */
const CLI_FILE_PLACEHOLDER = "<file>";

/** A file path as it would be typed in a review command. */
function reviewCommandFileArg(file: string | undefined): string {
  if (file === undefined) return CLI_FILE_PLACEHOLDER;
  return /\s/u.test(file) ? `"${file}"` : file;
}

/** One yes/no for every listed root, recorded against `scopeIdentity`. */
function askAboutExternalRoots(
  scopeIdentity: string,
  pendingRoots: readonly string[]
): CliTrustRequest["ask"] {
  return askOnceForAll(
    `Trust all ${pendingRoots.length} listed folder(s)?`,
    (allow) =>
      externalRootsTrustStore.setDecisions(
        scopeIdentity,
        pendingRoots,
        allow ? TRUST_DECISIONS.ALLOW : TRUST_DECISIONS.DENY
      )
  );
}

/** This workspace's undecided workspace-scope `trustedExternalRoots`. */
function workspaceExternalRootsTrustRequest(
  workingDir: string
): CliTrustRequest {
  const workspaceIdentity =
    ExternalRootsTrustStore.canonicalizeRoot(workingDir);
  const pendingRoots =
    ConfigurationUtils.getPendingWorkspaceExternalFileRoots(workspaceIdentity);
  return {
    heading:
      "This workspace requests external file roots that have not been approved yet:",
    items: pendingRoots,
    reviewCommand: "ctrlyoke trust-external-roots",
    ask: askAboutExternalRoots(workspaceIdentity, pendingRoots),
  };
}

/** The path a workflow file's folder approvals are keyed by. */
function workflowTrustPath(workflowFile: string): string {
  const authoredPath = getAuthoredSourcePath(workflowFile);
  return (
    resolveWorkflowTrustSourcePath({ sourceDefinitionPath: authoredPath }) ??
    authoredPath
  );
}

/**
 * The workflow's undecided `trustedExternalRoots`. `workflowFile` is the file
 * the review command names; `trustPath` is what the approvals are keyed by.
 */
function workflowExternalRootsTrustRequest(
  workflow: Pick<PromptFile, "trustedExternalRoots">,
  workingDir: string,
  workflowFile: string,
  trustPath = workflowTrustPath(workflowFile)
): CliTrustRequest {
  const workflowIdentity = ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
    workingDir,
    trustPath
  );
  const pendingRoots = ConfigurationUtils.getPendingRootsForWorkflow(
    workingDir,
    trustPath,
    workflow.trustedExternalRoots
  );
  return {
    heading:
      "This workflow requests external file roots that have not been approved yet:",
    items: pendingRoots,
    reviewCommand: `ctrlyoke trust-workflow-external-roots ${reviewCommandFileArg(workflowFile)}`,
    ask: askAboutExternalRoots(workflowIdentity, pendingRoots),
  };
}

/**
 * Ask about a recorded run's undecided `trustedExternalRoots`, as `run` does
 * for a file. Called before the command changes any run state, so a refusal
 * leaves nothing behind.
 */
async function exitUnlessRunRootsDecided(
  definition: WorkingFile,
  workspaceRoot: string,
  address: RunAddress,
  lineageRepository: WorkflowLineageRepository,
  json: boolean
): Promise<void> {
  const trustPath = await readRunTrustSourcePath(
    workspaceRoot,
    address,
    definition,
    lineageRepository
  );
  if (!trustPath) return;
  // A workflow never saved as a file is keyed by its lineage folder. The run's
  // own copy resolves to that folder, so it is what the command can review.
  const runFile = WorkflowPaths.runFilePath(
    workspaceRoot,
    address.workflowKey,
    address.runRef
  );
  await exitUnlessTrustDecided(
    workflowExternalRootsTrustRequest(
      definition,
      workspaceRoot,
      trustPath === workflowTrustPath(runFile) ? runFile : trustPath,
      trustPath
    ),
    json,
    workspaceRoot
  );
}

/**
 * The workflow's secret grants that are not allowed. Denied grants are
 * asked about again, as in the dashboard: unlike a denied root or setting,
 * a denied grant stops the run, so an earlier "no" has to be revisitable.
 */
function secretGrantsTrustRequest(
  workflow: PromptFile,
  workingDir: string,
  workflowFile: string | undefined
): CliTrustRequest {
  const workspaceIdentity =
    ExternalRootsTrustStore.canonicalizeRoot(workingDir);
  const unallowedGrants = secretGrantsTrustStore.getUnallowedGrants(
    workspaceIdentity,
    getWorkflowSecretGrants(workflow)
  );
  return {
    heading:
      "This workflow requests secret grants that have not been approved yet:",
    items: unallowedGrants,
    reviewCommand: `ctrlyoke trust-secret-grants ${reviewCommandFileArg(workflowFile)}`,
    ask: askOnceForAll(
      `Trust all ${unallowedGrants.length} listed secret grant(s)?`,
      (allow) =>
        secretGrantsTrustStore.setDecisions(
          workspaceIdentity,
          unallowedGrants,
          allow ? TRUST_DECISIONS.ALLOW : TRUST_DECISIONS.DENY
        )
    ),
  };
}

async function dryRunCommand(
  resolvedFile: string | undefined,
  options: RunOptions,
  config: ResolvedCliConfig,
  harness: HarnessId,
  workingDir: string,
  hostCanProvidePty: boolean,
  supportsConcurrentInteractiveSessions: boolean,
  platform: NodePlatformAdapter,
  factory: IntegrationFactory,
  userFeedbackSink: ConsoleUserFeedbackSink
): Promise<void> {
  try {
    assertHarnessId(harness);
    const parser = new PromptFileParser(platform, userFeedbackSink);
    const workflow: PromptFile | null = options.prompt
      ? { steps: [{ prompt: options.prompt }] }
      : await parser.parsePromptFile(resolvedFile!);
    if (!workflow) {
      throw new Error(
        parser.lastNewerSchemaError?.message ??
          `Failed to load workflow file: ${resolvedFile}`
      );
    }

    const overrides = buildCliPropertyOverrides(options, harness);
    const notices = applyCliPropertyOverrides(workflow, overrides);
    if (!options.quiet && !options.json) {
      for (const notice of notices) console.log(chalk.yellow(notice));
    }

    if (resolvedFile) {
      await exitUnlessTrustDecided(
        workflowExternalRootsTrustRequest(workflow, workingDir, resolvedFile),
        options.json === true,
        workingDir
      );
    }

    mergeCliVarsIntoWorkflow(workflow, config.vars);
    await warnUnusedCliVariables(workflow, config.vars, resolvedFile, platform);
    const runStartView = VarSubstitutor.substituteWorkflowView(
      workflow,
      workflow.vars ?? {},
      "run-start"
    );
    await exitUnlessTrustDecided(
      secretGrantsTrustRequest(workflow, workingDir, resolvedFile),
      options.json === true,
      workingDir
    );

    const previewWorkflow = runStartView;
    collectWorkflowHarnesses(previewWorkflow, harness);
    const capabilityRegistry = createCliCapabilityRegistry();
    let capabilities;
    try {
      capabilities = await capabilityRegistry.getSnapshot();
    } finally {
      capabilityRegistry.dispose();
    }
    const defaultsContext = SettingsPropertyResolver.createContext({
      hostCanProvidePty,
    });
    const defaults = {
      ...defaultsContext.defaults,
      harness,
      modelsByHarness: defaultsContext.defaults.modelsByHarness,
    };
    const integrations = new Map<
      HarnessId,
      ReturnType<IntegrationFactory["createForPreview"]>
    >();
    const outputHistoryManager = new OutputHistoryManager(workingDir);
    const runAddress = resolvedFile
      ? WorkflowPaths.parseRunFilePath(workingDir, resolvedFile)
      : undefined;
    const historyFilePath = runAddress
      ? outputHistoryManager.getHistoryFilePath(
          runAddress.workflowKey,
          runAddress.runRef
        )
      : "";
    const service = new ExecutionPreviewService({
      defaults,
      capabilities,
      modelReasoningEfforts:
        await getWorkspaceModelReasoningEfforts(workingDir),
      getHarness: (harnessId, executionWorkspace) => {
        let integration = integrations.get(harnessId);
        if (!integration) {
          integration = factory.createForPreview(harnessId, executionWorkspace);
          integrations.set(harnessId, integration);
        }
        return integration.getExecutionPreviewHarness();
      },
      workspaceRoot: workingDir,
      workspaceRoots: platform.getWorkspaceRoots(),
      approvedExternalRoots:
        platform.getApprovedExternalFileRoots?.(workingDir),
      namedWorkspaceRoots: platform.getNamedWorkspaceRoots(),
      extensionPath: platform.getExtensionPath(),
      hostCanProvidePty,
      supportsConcurrentInteractiveSessions,
      cwd: workingDir,
      platform: process.platform,
      dynamicQueueConfig: ConfigurationUtils.getDynamicQueueConfig(),
      resolvePriorContextItems: createPriorContextResolver({
        workspaceRoot: workingDir,
        historyFilePath,
        outputResolver: outputHistoryManager.getRunOutputResolver(),
      }),
    });

    let preview: WorkflowExecutionPreview;
    try {
      preview = await service.build({
        workflow: previewWorkflow,
        sourcePath: resolvedFile,
        sourceDefinitionPath: resolvedFile,
        variables: config.vars,
      });
    } finally {
      for (const integration of integrations.values()) {
        integration.dispose();
      }
    }

    // A substitution the run would reject is invalid input, like a bad
    // `--var`: report it with the usage exit code before anything is shown.
    const substitutionBlocker = preview.substitutionBlockers?.[0];
    if (substitutionBlocker) {
      throw new VarSubstitutionValidationError(substitutionBlocker.message);
    }

    const output = buildCliPreviewJsonResult(preview);
    if (options.json) {
      process.stdout.write(JSON.stringify(output) + "\n");
    } else if (!options.quiet) {
      CliTerminalFormatter.renderExecutionPreview(output);
    }

    // A run would refuse to start while an enabled step is empty, so the dry
    // run fails the same way it does for an error diagnostic.
    const hasErrors =
      (output.unfinishedSteps?.length ?? 0) > 0 ||
      output.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
      );
    process.exit(hasErrors ? 1 : 0);
  } catch (error) {
    reportCliError(error, { json: options.json === true, command: "dry run" });
  }
}

function collectWorkflowHarnesses(
  workflow: PromptFile,
  defaultHarness: HarnessId
): Set<HarnessId> {
  const values = [
    defaultHarness,
    workflow.harness,
    ...(workflow.steps ?? []).filter(isPromptStep).map((step) => step.harness),
    ...(workflow.finalStep && isPromptStep(workflow.finalStep)
      ? [workflow.finalStep.harness]
      : []),
  ].filter((value): value is HarnessId => value !== undefined);
  for (const value of values) {
    assertHarnessId(value);
  }
  return new Set(values as HarnessId[]);
}

function isRunCommandOptions(
  options: RunOptions | RerunOptions | AppendOptions | ContinueOptions
): options is RunOptions {
  return "dryRun" in options;
}

function createCliCapabilityRegistry(): HarnessCapabilityRegistry {
  const registry = new HarnessCapabilityRegistry({
    sourceFactory: (harnessId): HarnessCapabilitySource => {
      const provider = IntegrationFactory.createCapabilityProvider(harnessId);
      return {
        provider: {
          config: provider.config,
          capabilities: provider.capabilities,
          // Dry-run must not launch a harness, including a --version probe.
          // Static declarations are therefore intentionally unverified; the
          // shared analyzer still reports their exact fidelity diagnostics.
          checkAvailability: async () => true,
        },
      };
    },
  });
  return registry;
}

async function resolveCliJsonOutputProjection(
  instance: WorkflowInstance,
  state: QueueState,
  workspaceRoot: string
) {
  const address =
    instance.getRunAddress() ??
    (state.workflowKey && state.runRef
      ? { workflowKey: state.workflowKey, runRef: state.runRef }
      : undefined);
  if (!address) return undefined;

  const workflowFile = instance.promptQueue.getWorkflowFile();
  const finalStepRuntime = instance.promptQueue.getFinalStepRuntime();
  const finalPassCount = getFinalStepPassCount(finalStepRuntime);
  const queueTargets: OutputExecutionTarget[] = state.steps.map(
    (_, stepIndex) => ({
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex,
    })
  );
  const finalStepTargets: OutputExecutionTarget[] = workflowFile.finalStep
    ? Array.from({ length: finalPassCount }, (_, loopIndex) => ({
        kind: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex,
      }))
    : [];
  const manifestPath = instance
    .getOutputHistoryManager()
    .getHistoryFilePath(address);

  const resolver = instance.getOutputHistoryManager().getRunOutputResolver();
  const projectionOptions = {
    workspaceRoot,
    approvedExternalRoots: ConfigurationUtils.getAgentExternalRoots(
      ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot)
    ),
  };
  return {
    projection: await resolver.resolveAttemptProjection(
      manifestPath,
      queueTargets,
      finalStepTargets,
      projectionOptions
    ),
    subWorkflowLevels: await resolveCliSubWorkflowLevels(
      workspaceRoot,
      manifestPath,
      resolver,
      projectionOptions,
      address.child
    ),
  };
}

async function executeAddressedCliOperation(
  operation: Exclude<
    CliRunOperation,
    { kind: typeof CLI_RUN_OPERATION_KINDS.RUN }
  >,
  options: RunOptions | RerunOptions | AppendOptions | ContinueOptions,
  workspaceRoot: string,
  platform: NodePlatformAdapter,
  instance: WorkflowInstance,
  hostCanProvidePty: boolean,
  userFeedbackSink: ConsoleUserFeedbackSink,
  onWorkflowLoaded: () => void
): Promise<void> {
  const workflowKey = await resolveCliWorkflowKey(
    workspaceRoot,
    new WorkflowLineageRepository(),
    operation.workflow,
    (message) => console.error(message)
  );
  const history = new OutputHistoryManager(workspaceRoot);
  const lineageRepository = new WorkflowLineageRepository();
  const warnIfNeeded = async (): Promise<void> => {
    onWorkflowLoaded();
    warnAboutClampedInteractiveSteps(
      instance.promptQueue.getWorkflowFile(),
      hostCanProvidePty
    );
  };

  if (operation.kind === CLI_RUN_OPERATION_KINDS.RERUN) {
    const sourceRunRef = await resolveCliRunRefAtLineage(
      workspaceRoot,
      history,
      workflowKey,
      operation.from,
      "--from"
    );
    await assertLineageAvailableForCli(workspaceRoot, workflowKey);
    const descriptor = await lineageRepository.readDescriptor(
      workspaceRoot,
      workflowKey
    );
    const source = await readRunDefinition(
      workspaceRoot,
      workflowKey,
      sourceRunRef
    );
    const overrides = buildCliPropertyOverrides(
      options,
      ConfigurationUtils.getIntegrationMode()
    );
    applyCliPropertyOverrides(structuredClone(source), overrides);
    await exitUnlessRunRootsDecided(
      source,
      workspaceRoot,
      { workflowKey, runRef: sourceRunRef },
      lineageRepository,
      options.json === true
    );
    const seeded = await WorkingFileManager.seedNewRun(
      workspaceRoot,
      workflowKey,
      sourceRunRef,
      {},
      lineageRepository,
      {
        definitionRevision: source.definitionRevision ?? 1,
        descriptorRevision: descriptor.revision,
      },
      // This seed is executed on the next line, so the manifest opens RUNNING.
      EXECUTION_STATES.RUNNING
    );
    await instance.executeSeededRun(
      seeded,
      workflowKey,
      undefined,
      async () => {
        await applyAddressedCliPropertyOverrides(
          instance,
          options,
          ConfigurationUtils.getIntegrationMode(),
          true,
          overrides
        );
        await warnIfNeeded();
      }
    );
    return;
  }

  const runRef = await resolveCliRunRefAtLineage(
    workspaceRoot,
    history,
    workflowKey,
    operation.run,
    "--run"
  );
  const resolved = await resolveCliChildRun(
    workspaceRoot,
    { workflowKey, runRef },
    options.child
  );
  const address = isChildRunAddress(resolved)
    ? directContinuationOf(resolved)
    : resolved;
  if (isChildRunAddress(address)) {
    const joined = await ChildRunStore.readJoined(workspaceRoot, address);
    assertChildRunContinuable(joined);
    // Return an exact, pasteable selector even when the caller omitted attempts.
    options.child = formatChildRunSelector(address.child);
  }
  const target = await RunContinuationService.validateContinuationTarget(
    workspaceRoot,
    address,
    lineageRepository,
    operation.kind === CLI_RUN_OPERATION_KINDS.APPEND
      ? RUN_CONTINUATION_ACTIONS.APPEND
      : RUN_CONTINUATION_ACTIONS.CONTINUE,
    false,
    cliRunnerHostIdentity
  );
  const persisted = isChildRunAddress(address)
    ? (await ChildRunStore.readJoined(workspaceRoot, address)).workingFile
    : await readRunDefinition(workspaceRoot, workflowKey, runRef);
  const askAboutRoots = (): Promise<void> =>
    exitUnlessRunRootsDecided(
      persisted,
      workspaceRoot,
      address,
      lineageRepository,
      options.json === true
    );
  const execute = async (revision: number): Promise<void> => {
    const prepared = async (): Promise<void> => {
      await applyAddressedCliPropertyOverrides(
        instance,
        options,
        ConfigurationUtils.getIntegrationMode(),
        false
      );
      await warnIfNeeded();
    };
    if (isChildRunAddress(address)) {
      await instance.continueChildRunDirectly(address, revision, prepared);
    } else {
      await instance.executeContinuationAtRun(
        workflowKey,
        runRef,
        revision,
        prepared
      );
    }
  };

  if (operation.kind === CLI_RUN_OPERATION_KINDS.APPEND) {
    const tail = await loadAppendTail(
      operation,
      options as AppendOptions,
      workspaceRoot,
      platform,
      userFeedbackSink,
      address,
      lineageRepository
    );
    await askAboutRoots();
    const appended = await RunContinuationService.appendStepsToRun(
      workspaceRoot,
      address,
      tail,
      target.definitionRevision,
      ConfigurationUtils.getGlobalMaxSteps(),
      lineageRepository,
      target.allowInterruptedRun
    );
    const unapprovedGrants = findUnapprovedStepSecretGrants(
      tail.steps,
      appended.workingFile,
      workspaceRoot
    );
    if (unapprovedGrants.length > 0) {
      console.error(
        chalk.yellow(
          formatAppendedUnapprovedSecretGrantsWarning(unapprovedGrants)
        )
      );
    }
    await execute(appended.definitionRevision);
    return;
  }

  await askAboutRoots();
  recordContinueUsageGuardOverride(instance, persisted);
  await execute(target.definitionRevision);
}

async function applyAddressedCliPropertyOverrides(
  instance: WorkflowInstance,
  options: RunOptions | RerunOptions | AppendOptions | ContinueOptions,
  defaultHarness: HarnessId,
  includeHarnessAndModel: boolean,
  prebuiltOverrides?: ReturnType<typeof buildCliPropertyOverrides>
): Promise<void> {
  const queue = instance.promptQueue;
  const state = queue.getState();
  const workflow = state.childRun
    ? structuredClone(queue.getWorkflowFile())
    : queue.getWorkflowFile();
  const overrides =
    prebuiltOverrides ??
    buildCliPropertyOverrides(
      includeHarnessAndModel
        ? options
        : { ...options, harness: undefined, model: undefined },
      defaultHarness
    );
  let notices: string[];
  if (overrides.forced.size > 0) {
    notices = await persistForcedStepOverrides(instance.promptQueue, overrides);
  } else {
    const originalModel = workflow.model;
    notices = applyCliPropertyOverrides(workflow, overrides);
    const workflowProperties: Record<string, unknown> = {
      ...overrides.workflow,
    };
    if (overrides.workflow.toolPermissions) {
      workflowProperties.toolPermissions = workflow.toolPermissions;
    }
    if (originalModel !== undefined && workflow.model === undefined) {
      workflowProperties.model = undefined;
    }
    if (Object.keys(workflowProperties).length > 0) {
      // Addressed child writes are checked against the revision that supplied
      // the overrides, including the base for a tool-permission patch.
      if (state.childRun)
        queue.expectDefinitionRevision(state.definitionRevision);
      await queue.updateWorkingFileProperties(workflowProperties, {
        allowDeletes: true,
      });
    }
  }
  if (!options.quiet && !options.json) {
    for (const notice of notices) console.log(chalk.yellow(notice));
  }
}

/** The steps `append` adds to `address`, parsed and rebased the way the real append does. */
async function loadAppendTail(
  operation: Extract<CliRunOperation, { kind: "append" }>,
  options: AppendOptions,
  workspaceRoot: string,
  platform: NodePlatformAdapter,
  userFeedbackSink: ConsoleUserFeedbackSink,
  address: RunAddress,
  lineageRepository: WorkflowLineageRepository
): Promise<ParallelGroupTopology> {
  const descriptor = await lineageRepository.readDescriptor(
    workspaceRoot,
    address.workflowKey
  );
  // A child run appends relative to its own recorded base, not the
  // lineage's latest source file.
  const runLaunchContext = await readRunLaunchContext(workspaceRoot, address, {
    imported: Boolean(descriptor.importedFrom),
  });
  return parseAppendTail(
    operation,
    options,
    platform,
    userFeedbackSink,
    runLaunchContext
      ? runLaunchContext.sourceDefinitionPath
      : descriptor.originalFile
  );
}

async function parseAppendTail(
  operation: Extract<CliRunOperation, { kind: "append" }>,
  options: AppendOptions,
  platform: NodePlatformAdapter,
  userFeedbackSink: ConsoleUserFeedbackSink,
  destinationDefinitionPath?: string
): Promise<ParallelGroupTopology> {
  let topology: ParallelGroupTopology;
  if (options.prompt) {
    topology = { steps: [{ prompt: options.prompt }], parallelGroups: [] };
  } else {
    if (!operation.file) {
      throw new Error("Append source was not provided");
    }
    const parsed = await parseCliPromptFile(
      operation.file,
      platform,
      userFeedbackSink
    );
    if (!parsed.steps?.length) {
      throw new Error("Append source must contain at least one workflow step");
    }
    const sourcePath = resolveCliFileArgument(operation.file);
    const workspaceRoot = platform.getWorkspaceRoot();
    const steps = workspaceRoot
      ? await rebaseWorkflowStepPaths(parsed.steps, sourcePath, workspaceRoot, {
          namedRoots: platform.getNamedWorkspaceRoots(),
          trustedRoots: platform.getWorkspaceRoots(),
          destinationDefinitionPath,
        })
      : parsed.steps;
    topology = { steps, parallelGroups: parsed.parallelGroups ?? [] };
  }

  return {
    ...topology,
    steps: applyCliAppendOverrides(
      topology.steps,
      options.harness as HarnessId | undefined,
      options.model
    ),
  };
}

async function assertLineageAvailableForCli(
  workspaceRoot: string,
  workflowKey: WorkflowKey
): Promise<void> {
  await assertLineageAvailable(workspaceRoot, workflowKey, true);
}

async function readRunDefinition(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): Promise<WorkingFile> {
  try {
    return expandStepPresetReferences(
      JSON.parse(
        await readFile(
          WorkflowPaths.runFilePath(workspaceRoot, workflowKey, runRef),
          "utf8"
        )
      ) as WorkingFile
    );
  } catch (error) {
    throw new Error(
      `Failed to read run ${workflowKey}/${runRef}: ${getErrorMessage(error)}`
    );
  }
}

async function validateCommand(
  file: string,
  options: ValidateCommandOptions = {}
): Promise<void> {
  Log.initializeCli(process.cwd(), false);
  const workingDir = process.cwd();
  configService.setUserBackend(createUserConfigBackend());
  configService.setWorkspaceBackend(createWorkspaceConfigBackend(workingDir));
  configService.setCliOverlay({});
  const resolvedFile = resolveCliFileArgument(file);
  const compatibilityRequested =
    options.harness !== undefined || options.allInstalledHarnesses === true;

  let strictPolicy: CliValidateStrictPolicy | undefined;
  let target: CliValidationTarget | undefined;
  try {
    if (options.harness && options.allInstalledHarnesses) {
      throw new Error(
        "--harness and --all-installed-harnesses cannot be used together"
      );
    }
    if (options.harness) {
      assertHarnessId(options.harness);
      target = {
        kind: CLI_VALIDATE_TARGET_KINDS.HARNESS,
        harness: options.harness,
      };
    } else if (options.allInstalledHarnesses) {
      target = { kind: CLI_VALIDATE_TARGET_KINDS.ALL_INSTALLED_HARNESSES };
    }
    if (typeof options.strict === "string") {
      if (!compatibilityRequested) {
        throw new Error(
          "--strict <policy> requires --harness or --all-installed-harnesses"
        );
      }
      strictPolicy = parseCliValidateStrictPolicy(options.strict);
    }
  } catch (error) {
    reportCliError(error, {
      json: options.json,
      envelope: (message) =>
        buildCliValidationJsonResult({
          success: false,
          parsed: false,
          workflowFile: resolvedFile,
          error: message,
        }),
    });
    return;
  }

  // Check file existence before invoking the parser to avoid internal Log.error() noise.
  try {
    await access(resolvedFile);
  } catch {
    reportCliError(new Error(`File not found: ${resolvedFile}`), {
      json: options.json,
      envelope: (message) =>
        buildCliValidationJsonResult({
          success: false,
          parsed: false,
          workflowFile: resolvedFile,
          error: message,
        }),
    });
    return;
  }

  try {
    const [{ PromptFileParser }, { countWorkflowExecutionSteps }] =
      await Promise.all([
        import("./core/PromptFileParser.js"),
        import("./core/ExecutionPreviewService.js"),
      ]);
    const parser = new PromptFileParser();
    const result = await parser.parsePromptFile(resolvedFile);
    if (!result) {
      const newerSchemaError = parser.lastNewerSchemaError;
      if (newerSchemaError) {
        reportCliError(newerSchemaError, {
          json: options.json,
          envelope: (message) =>
            buildCliValidationJsonResult({
              success: false,
              parsed: false,
              workflowFile: resolvedFile,
              error: message,
              errorCode: CLI_VALIDATE_ERROR_CODES.WORKFLOW_NEWER_FORMAT,
            }),
        });
        return;
      }
      const message =
        parser.lastParseError?.message ??
        `${path.basename(resolvedFile)} failed validation`;
      reportCliError(new Error(message), {
        json: options.json,
        envelope: (redacted) =>
          buildCliValidationJsonResult({
            success: false,
            parsed: false,
            workflowFile: resolvedFile,
            error: redacted,
          }),
        writeErr: (redacted) => console.error(chalk.red(`✗ ${redacted}`)),
      });
      return;
    }

    // Ajv proves the file's shape; this is the semantic pass the dashboard runs
    // on load, so the CLI reports the same errors instead of calling a workflow
    // valid that the extension would refuse. Its warnings never fail the run —
    // the workflow loads and executes, something in it just will not take
    // effect — so they are reported whether or not compatibility was requested.
    const stepValidation = parser.validateWorkflowSteps(result.steps ?? [], {
      finalStep: result.finalStep,
      parallelGroups: result.parallelGroups,
      workflowProperties: result,
      outerTemplate: result.outerTemplate,
      globalMaxSteps: ConfigurationUtils.getGlobalMaxSteps(),
      warnOnParentReferences: true,
      // An unfinished step or inline workflow loads with a warning; `validate`
      // turns those findings into errors below, once, from the parse warnings.
      workingFile: true,
      allowEmptySteps: true,
    });
    const warnings = [
      ...result.warnings,
      ...stepValidation.warnings.filter(
        (warning) =>
          warning.code !==
          WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_INLINE_WORKFLOW
      ),
    ];

    if (options.strict !== undefined && result.warnings.length > 0) {
      const message = `Unknown workflow fields are errors in strict mode: ${result.warnings.map((warning) => warning.propertyPointer).join(", ")}`;
      reportCliError(new Error(message), {
        json: options.json,
        envelope: (redacted) =>
          buildCliValidationJsonResult({
            success: false,
            parsed: true,
            workflowFile: resolvedFile,
            warnings,
            error: redacted,
          }),
        writeErr: () => {
          console.error(
            chalk.red(`✗ ${path.basename(resolvedFile)} failed validation`)
          );
          renderCliValidationWarnings(warnings);
          console.error(chalk.red(`  ${message}`));
        },
      });
      return;
    }

    if (!stepValidation.valid) {
      const message = stepValidation.errors.join("; ");
      reportCliError(new Error(message), {
        json: options.json,
        envelope: (redacted) =>
          buildCliValidationJsonResult({
            success: false,
            parsed: true,
            workflowFile: resolvedFile,
            warnings,
            error: redacted,
          }),
        writeErr: () => {
          console.error(
            chalk.red(`✗ ${path.basename(resolvedFile)} failed validation`)
          );
          for (const error of stepValidation.errors)
            console.error(chalk.red(`  ${error}`));
        },
      });
      return;
    }

    // CI uses `validate` to check that a workflow can run, and an unfinished
    // step or an inline workflow with no steps cannot.
    const unfinished = warnings.filter(isUnfinishedStepWarning);
    if (unfinished.length > 0) {
      const message = unfinished.map((warning) => warning.message).join("; ");
      reportCliError(new Error(message), {
        json: options.json,
        envelope: (redacted) =>
          buildCliValidationJsonResult({
            success: false,
            parsed: true,
            workflowFile: resolvedFile,
            warnings,
            error: redacted,
            errorCode: CLI_VALIDATE_ERROR_CODES.UNFINISHED_STEPS,
          }),
        writeErr: () => {
          console.error(
            chalk.red(`✗ ${path.basename(resolvedFile)} failed validation`)
          );
          for (const warning of unfinished)
            console.error(chalk.red(`  ${warning.message}`));
        },
      });
      return;
    }

    if (!compatibilityRequested) {
      if (options.json) {
        process.stdout.write(
          JSON.stringify(
            buildCliValidationJsonResult({
              success: true,
              parsed: true,
              workflowFile: resolvedFile,
              consumerCount: 0,
              warnings,
            })
          ) + "\n"
        );
      } else {
        console.log(chalk.green(`✓ ${path.basename(resolvedFile)} is valid`));
        const stepCount = countWorkflowExecutionSteps(result) || 1;
        console.log(chalk.dim(`  ${stepCount} step(s)`));
        renderCliValidationWarnings(warnings);
      }
      process.exit(0);
      return;
    }

    const capabilityRegistry = new HarnessCapabilityRegistry();
    try {
      const capabilities = await capabilityRegistry.getSnapshot();
      const harnesses = selectCliValidationHarnesses(target!, capabilities);
      const analysis = analyzeCliCompatibility(
        result,
        capabilities,
        harnesses,
        undefined,
        {
          allInstalled:
            target!.kind === CLI_VALIDATE_TARGET_KINDS.ALL_INSTALLED_HARNESSES,
          modelReasoningEfforts:
            await getWorkspaceModelReasoningEfforts(workingDir),
        }
      );
      const failed = hasCliValidationFailures(
        analysis.diagnostics,
        strictPolicy
      );
      const jsonTarget = createCliValidationJsonTarget(
        target!,
        harnesses,
        capabilities
      );

      if (options.json) {
        process.stdout.write(
          JSON.stringify(
            buildCliValidationJsonResult({
              success: !failed,
              parsed: true,
              workflowFile: resolvedFile,
              target: jsonTarget,
              strict: strictPolicy,
              consumerCount: analysis.consumerCount,
              diagnostics: analysis.diagnostics,
              warnings,
            })
          ) + "\n"
        );
      } else {
        renderCliCompatibilityValidation(
          resolvedFile,
          result,
          target!,
          harnesses,
          capabilities,
          strictPolicy,
          analysis.consumerCount,
          analysis.diagnostics
        );
        renderCliValidationWarnings(warnings);
      }
      process.exit(failed ? 1 : 0);
    } finally {
      capabilityRegistry.dispose();
    }
  } catch (err) {
    reportCliError(err, {
      json: options.json,
      envelope: (redacted) =>
        buildCliValidationJsonResult({
          success: false,
          parsed: true,
          workflowFile: resolvedFile,
          error: redacted,
        }),
    });
  }
}

/**
 * Workflow warnings, printed under whichever validation summary ran. Unknown
 * property warnings become errors in strict mode; other findings remain
 * non-blocking and harness-independent.
 */
function renderCliValidationWarnings(
  warnings: readonly WorkflowValidationWarning[]
): void {
  if (warnings.length === 0) {
    return;
  }
  console.log(
    chalk.yellow(
      `  ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`
    )
  );
  for (const warning of warnings) {
    console.log(chalk.yellow(`  ⚠ ${warning.message}`));
    console.log(chalk.dim(`    ${warning.propertyPointer} (${warning.code})`));
  }
}

function createCliValidationJsonTarget(
  target: CliValidationTarget,
  harnesses: readonly HarnessId[],
  capabilities: Awaited<ReturnType<HarnessCapabilityRegistry["getSnapshot"]>>
): NonNullable<ReturnType<typeof buildCliValidationJsonResult>["target"]> {
  const selectedHarnesses: CliValidationJsonHarness[] = harnesses.map(
    (harnessId) => ({
      harnessId,
      available: capabilities.harnesses[harnessId]?.available === true,
      version: capabilities.harnesses[harnessId]?.version ?? null,
    })
  );
  return { kind: target.kind, harnesses: selectedHarnesses };
}

function renderCliCompatibilityValidation(
  resolvedFile: string,
  workflow: PromptFile,
  target: CliValidationTarget,
  harnesses: readonly HarnessId[],
  capabilities: Awaited<ReturnType<HarnessCapabilityRegistry["getSnapshot"]>>,
  strictPolicy: CliValidateStrictPolicy | undefined,
  consumerCount: number,
  diagnostics: readonly CompatibilityDiagnostic[]
): void {
  console.log(chalk.green(`✓ ${path.basename(resolvedFile)} is valid`));
  const targetLabel =
    target.kind === CLI_VALIDATE_TARGET_KINDS.HARNESS
      ? `target harness ${getHarnessDisplayName(target.harness!)}`
      : `all installed harnesses (${harnesses.length})`;
  console.log(chalk.dim(`  Compatibility: ${targetLabel}`));
  if (strictPolicy) {
    console.log(chalk.dim(`  Strict policy: ${strictPolicy}`));
  }
  console.log(chalk.dim(`  AI consumers: ${consumerCount}`));
  if (target.kind === CLI_VALIDATE_TARGET_KINDS.ALL_INSTALLED_HARNESSES) {
    const versions = harnesses.map((harnessId) => {
      const version = capabilities.harnesses[harnessId]?.version;
      return `${getHarnessDisplayName(harnessId)}${version ? ` ${version}` : ""}`;
    });
    console.log(chalk.dim(`  Installed: ${versions.join(", ") || "none"}`));
  }

  for (const diagnostic of diagnostics) {
    const consumer = formatCompatibilityConsumer(workflow, diagnostic);
    const property = diagnostic.propertyPointer ?? diagnostic.capability;
    console.log(
      chalk.yellow(
        `  [${diagnostic.severity}] ${getHarnessDisplayName(diagnostic.harnessId)} — ${consumer} — ${property}`
      )
    );
    console.log(`    ${diagnostic.message}`);
    if (diagnostic.remediation) {
      console.log(chalk.dim(`    Remediation: ${diagnostic.remediation}`));
    }
  }
  if (diagnostics.length === 0) {
    console.log(chalk.green("  Compatibility: no findings"));
  }
}

function formatCompatibilityConsumer(
  workflow: PromptFile,
  diagnostic: CompatibilityDiagnostic
): string {
  if (!diagnostic.consumer) {
    return "workflow";
  }
  if (diagnostic.consumer.kind === FINAL_STEP_PHASES.FINAL_STEP) {
    return workflow.finalStep?.name?.trim() || "finalStep";
  }
  const step = workflow.steps?.[diagnostic.consumer.stepIndex];
  return step?.name?.trim() || `step ${diagnostic.consumer.stepIndex + 1}`;
}

interface TrustWorkflowExternalRootsOptions {
  cwd?: string;
  yes?: boolean;
}

/**
 * Review and approve this workspace's requested external file roots
 * (`permissions.trustedExternalRoots` at workspace scope). Ordinary
 * `ctrlyoke run` fails closed while any workspace-scope root is still
 * pending — see dev/backlog/ALLOWED_EXTERNAL_FILE_ROOTS_PLAN.md.
 */
async function trustExternalRootsCommand(
  options: TrustExternalRootsOptions
): Promise<void> {
  const workingDir = options.cwd ? path.resolve(options.cwd) : process.cwd();
  Log.initializeCli(workingDir, false);

  const userBackend = createUserConfigBackend();
  const workspaceBackend = createWorkspaceConfigBackend(workingDir);
  configService.setUserBackend(userBackend);
  configService.setWorkspaceBackend(workspaceBackend);

  const workspaceIdentity =
    ExternalRootsTrustStore.canonicalizeRoot(workingDir);
  const pendingRoots =
    ConfigurationUtils.getPendingWorkspaceExternalFileRoots(workspaceIdentity);

  const exitCode = await reviewExternalRootsCommand(
    workspaceIdentity,
    pendingRoots,
    `This workspace requests ${pendingRoots.length} external file root(s):`,
    "No pending external file roots to approve for this workspace.",
    options,
    createCliTrustIo(),
    externalRootsTrustStore
  );
  process.exit(exitCode);
}

/**
 * Review and approve a workflow's requested `trustedExternalRoots`. Ordinary
 * `ctrlyoke run` fails closed while any workflow-scope root is still pending.
 */
async function trustWorkflowExternalRootsCommand(
  file: string,
  options: TrustWorkflowExternalRootsOptions
): Promise<void> {
  const workingDir = path.resolve(options.cwd ?? process.cwd());
  const resolvedFile = resolveCliFileArgument(file);
  Log.initializeCli(workingDir, false);

  const userBackend = createUserConfigBackend();
  const workspaceBackend = createWorkspaceConfigBackend(workingDir);
  configService.setUserBackend(userBackend);
  configService.setWorkspaceBackend(workspaceBackend);

  let workflow;
  try {
    workflow = await parseCliPromptFile(resolvedFile);
  } catch (error) {
    reportCliError(error);
    return;
  }

  const workflowIdentity = ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
    workingDir,
    workflowTrustPath(resolvedFile)
  );
  const pendingRoots = ConfigurationUtils.getPendingWorkflowExternalFileRoots(
    ExternalRootsTrustStore.canonicalizeRoot(workingDir),
    workflowIdentity,
    workflow.trustedExternalRoots ?? []
  );
  const exitCode = await reviewExternalRootsCommand(
    workflowIdentity,
    pendingRoots,
    `This workflow requests ${pendingRoots.length} external file root(s):`,
    "No pending workflow external file roots to approve for this workflow.",
    options,
    createCliTrustIo(),
    externalRootsTrustStore
  );
  process.exit(exitCode);
}

interface CommitCommandOptions {
  model?: string;
  cwd?: string;
  hint?: string;
  printOnly?: boolean;
  all?: boolean;
  yes?: boolean;
}

async function commitCommand(options: CommitCommandOptions): Promise<void> {
  const workingDir = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const overlay: PartialCtrlYokeSettings = options.model
    ? { commit: { model: options.model } }
    : {};
  await bootstrapCliWorkspace({ cwd: workingDir }, overlay);

  const {
    CommitMessageGenerationError,
    CommitMessageGenerator,
    getMaxDiffSizeLabel,
  } = await import("./git/CommitMessageGenerator.js");
  if (!ConfigurationUtils.getCommitHarness()) {
    await IntegrationFactory.detectDefaultHarness();
  }
  const generator = new CommitMessageGenerator(
    undefined,
    cliRunnerHostIdentity
  );

  console.error(chalk.dim("Checking for changes..."));
  console.error(chalk.dim("Generating commit message..."));
  let diffResult;
  let message: string;
  try {
    const generated = await generateCommitMessageForChanges(
      generator,
      workingDir,
      options,
      options.hint
    );
    if (!generated.diffResult) {
      console.error("No changes detected. Stage or modify files first.");
      process.exit(0);
    }
    diffResult = generated.diffResult;
    message = generated.message;
  } catch (err) {
    const errMsg = getErrorMessage(err);
    console.error(chalk.red(`Error: ${errMsg}`));
    if (
      err instanceof CommitMessageGenerationError &&
      err.workflowKey &&
      err.runRef
    ) {
      console.error(
        chalk.dim(
          `Inspect the persisted run events at: ${WorkflowPaths.eventsPath(workingDir, err.workflowKey, err.runRef)}`
        )
      );
    }
    process.exit(1);
  }

  if (diffResult.truncated) {
    console.error(
      chalk.yellow(
        `Warning: Diff exceeded ${getMaxDiffSizeLabel()} and was truncated. Commit message may be incomplete.`
      )
    );
  }

  if (options.printOnly) {
    // Pipe-friendly: only the message goes to stdout.
    //   git commit -m "$(ctrlyoke commit --print-only)"
    console.log(message);
    return;
  }

  console.error();
  console.error(chalk.bold("Generated commit message:"));
  console.error(chalk.dim("─".repeat(52)));
  console.error(message);
  console.error(chalk.dim("─".repeat(52)));
  console.error();

  if (!diffResult.staged && !options.all) {
    console.error(
      chalk.yellow(
        "Nothing is staged. Stage files and re-run, or use --all to stage all changes."
      )
    );
    process.exit(CLI_USAGE_EXIT_CODE);
  }

  const { GitCommitter } = await import("./git/GitCommitter.js");
  const committer = new GitCommitter();
  try {
    const result = await commitGeneratedChanges(
      diffResult,
      message,
      workingDir,
      options,
      committer,
      () => confirmYesNo("Commit with this message? [y/N] ")
    );
    if (result === "aborted") {
      console.error("Aborted.");
      process.exit(0);
    }
    console.error(chalk.green("✓ Committed successfully"));
  } catch (err) {
    const execError = err as NodeJS.ErrnoException & {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
    };
    const errorDetails = [
      getErrorMessage(err),
      execError.stdout?.toString().trim(),
      execError.stderr?.toString().trim(),
    ].filter(Boolean);
    const errMsg = errorDetails.join("\n");
    console.error(chalk.red(`Error: ${errMsg}`));
    process.exit(1);
  }
}
