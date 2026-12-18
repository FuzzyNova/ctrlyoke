import { BUILT_IN_CONDITION_PRESETS } from "../../types/BuiltInConditionPresets";
import { BUILT_IN_STEP_PRESETS } from "../../types/BuiltInStepPresets";
import { BUILT_IN_WORKTREE_PRESETS } from "../../types/BuiltInWorktreePresets";
import { seedPresets } from "../../types/PresetSeeding";
import * as path from "path";
import { PromptFileParser } from "../PromptFileParser";
import { PromptQueue } from "../PromptQueue";
import { Log } from "../../utils/Log";
import {
  RUN_SETTINGS_SNAPSHOT_FIELDS,
  type SettingsDefaultsSource,
} from "../../types/RunSettingsSnapshot";
import {
  LIVE_SETTINGS_SOURCE,
  SnapshotSettingsSource,
  captureRunSettingsSnapshot,
} from "./SettingsDefaultsSources";
import {
  PromptFile,
  EXECUTION_STATES,
  isPromptStep,
  cliVarNamesOf,
  type WorkflowValidationWarning,
} from "../../types/CtrlYokeTypes";
import type {
  ConditionPreset,
  ParsedPromptFile,
  WorkflowLineageCreationOptions,
} from "../../types/CtrlYokeTypes";
import type { ChildRunLaunchTarget } from "../../types/SubWorkflowTypes";
import { HiddenLineageBusyError } from "./HiddenLineageReservation";
import type { IDashboardSink } from "../../types/IDashboardSink";
import { normalizeAgentSelection } from "../WorkflowStepSanitizer";
import type { CompatibilityDiagnostic } from "../../types/CompatibilityTypes";
import {
  CONDITION_USE_SITES,
  USER_FEEDBACK_SEVERITY,
} from "../../types/DashboardConstants";
import {
  seedDefaultCondition,
  type DefaultConditionSetting,
  type DefaultConditionSite,
} from "../../types/SettingsDefaultConditions";
import {
  FINAL_STEP_PHASES,
  WORKFLOW_PROPERTY_KEYS,
  STATUS_MESSAGE_SEVERITY,
  PROMPT_FILE_RELOAD_MODES,
  type HarnessId,
  type PromptFileReloadMode,
} from "../../types/DashboardConstants";
import { notifyUserFeedback, type UserFeedbackSink } from "../UserFeedbackSink";
import { findMissingWorkflowAssetDirectories } from "../../utils/WorkflowAssetWarnings";
import { StatusMessageReporter } from "./StatusMessageReporter";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import { readRunLaunchContext } from "./RunLaunchContextReader";
import { TimelineRecorder } from "./TimelineRecorder";

const F = RUN_SETTINGS_SNAPSHOT_FIELDS;

/** How a working file is being loaded. */
export interface WorkingFileLoadOptions {
  /**
   * The load is for running the file (continuing or re-running a run), so an
   * inline workflow with no steps is refused. Without it (opening, restoring
   * or auto-loading a draft or run) the file loads with a diagnostic.
   */
  refuseEmptyInlineWorkflows?: boolean;
}

/**
 * PromptFileLoader
 *
 * RESPONSIBILITY: Prompt File Loading & Validation
 *
 * Handles all prompt file I/O operations including:
 * - Loading and parsing prompt files
 * - Auto-saving dirty files before execution
 * - Reloading from working files (MCP/append scenarios)
 * - Validation and error handling
 */
export class PromptFileLoader {
  private readonly lineageRepository = new WorkflowLineageRepository();
  private lastMissingAssetDirectories: string[] = [];
  private lastSchemaWarnings: WorkflowValidationWarning[] = [];
  constructor(
    private promptFileParser: PromptFileParser,
    private promptQueue: PromptQueue,
    private getDashboard: () => IDashboardSink | undefined = () => undefined,
    private validateCompatibility?: (
      workflow: PromptFile
    ) => Promise<CompatibilityDiagnostic[]>,
    private onCompatibilityDiagnostics?: (
      diagnostics: CompatibilityDiagnostic[]
    ) => void,
    private readonly userFeedbackSink?: UserFeedbackSink,
    private readonly statusMessageReporter: StatusMessageReporter = new StatusMessageReporter(
      () => undefined,
      () => undefined
    )
  ) {}

  getLastMissingAssetDirectories(): readonly string[] {
    return this.lastMissingAssetDirectories;
  }

  getLastSchemaWarnings(): WorkflowValidationWarning[] {
    return [...this.lastSchemaWarnings];
  }

  /**
   * Load a prompt file into the queue without executing
   * @param filePath Path to the prompt file
   * @param workspaceFolderPath Path to workspace folder root for working file creation
   * @returns Working file path if created, undefined otherwise
   */
  async loadPromptFile(
    filePath: string,
    workspaceFolderPath?: string,
    parsedPromptFile?: ParsedPromptFile | null,
    lineageOptions?: WorkflowLineageCreationOptions
  ): Promise<string | undefined> {
    try {
      Log.debug(`[PromptFileLoader] Loading prompt file: ${filePath}`);

      // Parse prompt file (parser handles all formats including .prompt.md)
      const promptFile =
        parsedPromptFile === undefined
          ? await this.promptFileParser.parsePromptFile(filePath)
          : parsedPromptFile;

      if (!promptFile || !promptFile.steps) {
        notifyUserFeedback(
          this.userFeedbackSink,
          USER_FEEDBACK_SEVERITY.ERROR,
          "ctrlyoke: Failed to parse prompt file"
        );
        return undefined;
      }

      return await this.loadParsedPromptFile(
        promptFile,
        path.basename(filePath),
        workspaceFolderPath,
        filePath, // real source file path — stored as originalFile
        promptFile.warnings,
        promptFile.name,
        false,
        undefined,
        lineageOptions
      );
    } catch (error) {
      // The parent's step reports a busy child lineage under its onFail.
      if (error instanceof HiddenLineageBusyError) throw error;
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        `ctrlyoke: Failed to load file: ${error}`,
        undefined,
        error
      );
      return undefined;
    }
  }

  /**
   * Load an already-parsed/normalized PromptFile into the queue without executing.
   * Used for workflows created from a template: steps are substituted and
   * normalized in memory (there is no source file on disk), so `originalFile`
   * stays undefined and Save As is the only way to export a durable copy.
   * @param promptFile Normalized PromptFile (steps + any workflow-level properties)
   * @param displayName Display name used to derive the working file's basename
   * @param workspaceFolderPath Path to workspace folder root for working file creation
   * @returns Working file path if created, undefined otherwise
   */
  async loadFromMemory(
    promptFile: PromptFile,
    displayName: string,
    workspaceFolderPath?: string
  ): Promise<string | undefined> {
    try {
      return await this.loadFromMemoryOrThrow(
        promptFile,
        displayName,
        workspaceFolderPath
      );
    } catch (error) {
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        `ctrlyoke: Failed to create workflow: ${error}`,
        undefined,
        error
      );
      return undefined;
    }
  }

  /**
   * Throwing in-memory load for callers that route start failures themselves.
   * @param lineageName The exact name for the new lineage. Without it the
   *   name is derived from `displayName` like a file name, which keeps only
   *   the text after its last slash.
   * @param runFile The definition is a run's own (a child launched from a run
   *   file's inline body), so a nested inline body may hold its stable ids.
   *   Authored and template loads leave it off, which refuses them.
   */
  async loadFromMemoryOrThrow(
    promptFile: PromptFile,
    displayName: string,
    workspaceFolderPath?: string,
    lineageName?: string,
    sourceDefinitionPath?: string,
    lineageOptions?: WorkflowLineageCreationOptions,
    runFile = false
  ): Promise<string | undefined> {
    return this.loadParsedPromptFile(
      promptFile,
      displayName,
      workspaceFolderPath,
      undefined,
      [],
      lineageName,
      true,
      sourceDefinitionPath,
      lineageOptions,
      runFile
    );
  }

  /**
   * Load a joined child's launch (design §4.3): `definition` is what
   * `buildChildDefinition` built, settings defaults included, and it goes
   * straight into the queue. No draft is written: the launch is staged under
   * its parent run and the run is written from the queue when it starts
   * (`PromptQueue.promoteChildRun`). Throws on any failure.
   */
  async loadJoinedChildLaunchOrThrow(
    definition: PromptFile,
    displayName: string,
    workspaceFolderPath: string,
    target: ChildRunLaunchTarget,
    sourceDefinitionPath?: string
  ): Promise<string | undefined> {
    const workingFilePath = await this.loadParsedPromptFile(
      definition,
      displayName,
      workspaceFolderPath,
      undefined,
      [],
      displayName,
      true,
      sourceDefinitionPath,
      undefined,
      true,
      target
    );
    return workingFilePath;
  }

  /**
   * The settings defaults a load applies to `promptFile`: every execution
   * property it does not set, from settings (see `populateSettingsDefaults`).
   * An inline child passes `seedConditions: false`: it inherits its parent's
   * condition presets, so the settings library must not seed its own.
   */
  static settingsDefaultsFor(
    promptFile: PromptFile,
    seedConditions = true
  ): Record<string, unknown> {
    return PromptFileLoader.populateSettingsDefaults(
      PromptFileLoader.extractWorkflowProperties(promptFile),
      seedConditions
    );
  }

  /**
   * Shared tail of loadPromptFile/loadFromMemory: validate steps, create the
   * working file, copy/backfill workflow-level properties, load the queue,
   * and notify the dashboard.
   * @param authoredName The file's own workflow `name`. It becomes the new
   *   lineage's descriptor name in place of one derived from `displayName`;
   *   it is never copied into the working file. Template loads pass none,
   *   since the name chosen in the template dialog arrives as `displayName`.
   */
  private async loadParsedPromptFile(
    promptFile: PromptFile,
    displayName: string,
    workspaceFolderPath: string | undefined,
    originalFilePath: string | undefined,
    schemaWarnings: WorkflowValidationWarning[],
    authoredName?: string,
    throwOnFailure = false,
    assetSourceDefinitionPath?: string,
    lineageOptions?: WorkflowLineageCreationOptions,
    runFile = false,
    /** A joined child's launch: staged, never written (see `loadJoinedChildLaunchOrThrow`). */
    joinedChildLaunch?: ChildRunLaunchTarget
  ): Promise<string | undefined> {
    this.lastSchemaWarnings = [...schemaWarnings];
    if (!promptFile.steps) {
      if (throwOnFailure) throw new Error("Failed to parse prompt file");
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        "ctrlyoke: Failed to parse prompt file"
      );
      return undefined;
    }

    // Validate steps. A final-step-only workflow has no queued steps by design —
    // its final step appends them at runtime — so the finalStep is passed through
    // to keep the emptiness check honest.
    const validation = this.promptFileParser.validateWorkflowSteps(
      promptFile.steps,
      {
        finalStep: promptFile.finalStep,
        parallelGroups: promptFile.parallelGroups,
        workflowProperties: promptFile,
        outerTemplate: promptFile.outerTemplate,
        runFile,
        // Unfinished steps and inline workflows load with a warning in any
        // file; the startup pipeline refuses to run them, naming the steps.
        workingFile: true,
        allowEmptySteps: true,
      }
    );
    if (!validation.valid) {
      const errors = validation.errors.join("\n");
      if (throwOnFailure) throw new Error(`Validation failed:\n${errors}`);
      notifyUserFeedback(
        this.userFeedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        `ctrlyoke: Validation failed:\n${errors}`
      );
      return undefined;
    }

    await this.validateAndReportCompatibility(promptFile);

    // createWorkingFile prefers the queue's name over the file stem.
    if (authoredName) {
      this.promptQueue.setWorkflowName(authoredName);
    }

    // Create the lineage's draft under run storage/<workflowKey>/draft/.
    let workingFilePath: string | undefined;
    if (workspaceFolderPath && joinedChildLaunch) {
      // The definition is already complete (`buildChildDefinition` applied
      // the recorded settings defaults); nothing is written until it starts.
      workingFilePath = await this.promptQueue.stageChildRunLaunch(
        workspaceFolderPath,
        joinedChildLaunch,
        authoredName ?? displayName
      );
    } else if (workspaceFolderPath) {
      try {
        workingFilePath = await this.promptQueue.createWorkingFile(
          displayName,
          promptFile.steps,
          workspaceFolderPath,
          originalFilePath,
          lineageOptions,
          promptFile.parallelGroups
        );

        // Copy workflow-level properties from loaded file to working file
        // This ensures file properties take precedence over pending/global settings
        if (workingFilePath) {
          const updates =
            PromptFileLoader.extractWorkflowProperties(promptFile);

          if (Object.keys(updates).length > 0) {
            const result = await this.promptQueue.updateWorkingFileProperties(
              updates,
              {
                cliVarNames: cliVarNamesOf(promptFile),
              }
            );

            if (result?.appliedKeys.length) {
              for (const key of result.appliedKeys) {
                Log.trace(
                  `[PromptFileLoader] Copied workflow property '${key}' from loaded file to working file: ${JSON.stringify(updates[key])}`
                );
              }
              Log.trace(
                "[PromptFileLoader] Persisted workflow-level properties from loaded file to working file"
              );
            }
          }

          // Step 2: Populate defaults from VS Code/CLI settings for any properties
          // not explicitly specified in the source file. Apply to both the on-disk
          // working file AND the in-memory promptFile so getWorkflowFile() reflects
          // the full resolved configuration (e.g. toolPermissions from --headless).
          // The snapshot is what the root's defaults are computed from, and
          // what its sub-workflows will read, so the two cannot disagree.
          const settingsSnapshot = captureRunSettingsSnapshot();
          const defaults = PromptFileLoader.populateSettingsDefaults(
            updates,
            true,
            new SnapshotSettingsSource(settingsSnapshot)
          );

          // Written even when every property is explicit: the snapshot is the
          // run tree's, not just this root's.
          await this.promptQueue.updateWorkingFileProperties(defaults, {
            settingsDefaultedKeys: Object.keys(defaults),
            settingsSnapshot,
          });
          if (Object.keys(defaults).length > 0) {
            Object.assign(promptFile, defaults);
            Log.trace(
              `[PromptFileLoader] Populated VS Code defaults for new working file: ${Object.keys(defaults).join(", ")}`
            );
          }
        }
      } catch (error) {
        // A child launch without its lineage has no run to report on, so its
        // failure must reach the launching step rather than fall back.
        if (lineageOptions?.testLineage) {
          throw error;
        }
        Log.error("[PromptFileLoader] Failed to create working file:", error);
        // Continue without working file (fallback to in-memory queue)
      }
    } else {
      Log.warn(
        "[PromptFileLoader] No workspace folder, skipping working file creation"
      );
    }

    // Load prompts into queue with working file path
    this.promptQueue.loadPrompts(promptFile, workingFilePath);

    // Notify dashboard about file selection
    const dashboard = this.getDashboard();
    if (dashboard) {
      // Send full prompt objects with all properties
      dashboard.updateFileSelected(
        displayName,
        promptFile.steps,
        authoredName,
        promptFile.finalStep ?? null,
        this.promptQueue.getFinalStepRuntime(),
        undefined,
        undefined,
        undefined,
        undefined,
        schemaWarnings
      );
    }

    await this.warnAboutMissingWorkflowAssets(
      promptFile,
      workspaceFolderPath,
      originalFilePath ?? assetSourceDefinitionPath
    );

    Log.debug(
      `[PromptFileLoader] Loaded ${promptFile.steps.length} step(s)` +
        `${promptFile.finalStep ? " + final step" : ""} from ${displayName}`
    );

    return workingFilePath;
  }

  /**
   * Reload queue from working file
   * Handles three scenarios:
   * - 'replace': Loading a different session (resume/auto-load) → Clear queue and restore state
   * - 'merge': Same file changed (MCP/append) → Merge new prompts into existing queue
   * - 'auto': Detect based on queue state (IDLE = restore, otherwise = merge)
   *
   * @param workingFilePath Path to working file
   * @param mode Reload mode: 'replace' | 'merge' | 'auto' (default: 'auto')
   */
  async reloadFromWorkingFile(
    workingFilePath: string,
    mode: PromptFileReloadMode = PROMPT_FILE_RELOAD_MODES.AUTO,
    preventRunningAutoStart: boolean = false,
    workspaceFolderPath?: string,
    loadOptions: WorkingFileLoadOptions = {}
  ): Promise<void> {
    try {
      // A joined child is read through `ChildRunStore`, which resolves its
      // root run file from the state root.
      this.promptQueue.setWorkingFileWorkspaceRoot?.(workspaceFolderPath);
      // Read working file
      const workingFile =
        await this.promptQueue.readWorkingFile(workingFilePath);
      const address =
        WorkflowPaths.parseWorkingFileAddressFromPath(workingFilePath);
      const descriptor =
        address && workspaceFolderPath
          ? await this.lineageRepository.tryReadDescriptor(
              workspaceFolderPath,
              address.workflowKey
            )
          : undefined;
      if (descriptor) {
        this.promptQueue.syncWorkflowName(descriptor.workflowName);
      }
      // A relocated child run has no descriptor: it is addressed by its path
      // under the root run, and its name is the one its timeline recorded.
      const childAddress = workspaceFolderPath
        ? WorkflowPaths.parseRunAddressFromWorkingFile(
            workspaceFolderPath,
            workingFilePath
          )
        : undefined;
      const runAddress = childAddress?.child
        ? childAddress
        : address?.runRef
          ? { workflowKey: address.workflowKey, runRef: address.runRef }
          : undefined;
      if (childAddress?.child && workspaceFolderPath) {
        const childName = await new TimelineRecorder()
          .readManifest(
            WorkflowPaths.runAddressManifestPath(
              workspaceFolderPath,
              childAddress
            )
          )
          .then((manifest) => manifest.initialDefinition?.workflowName)
          .catch(() => undefined);
        if (childName) this.promptQueue.syncWorkflowName(childName);
      }
      // A child run's own recorded base, not the lineage's latest file.
      const runLaunchContext =
        runAddress && workspaceFolderPath
          ? await readRunLaunchContext(workspaceFolderPath, runAddress, {
              imported: Boolean(
                descriptor?.importedFrom || workingFile._runtime?.importedFrom
              ),
            })
          : undefined;
      const originalFilePath = runLaunchContext
        ? runLaunchContext.sourceDefinitionPath
        : descriptor?.originalFile;

      // Validate prompts (only if there are prompts to validate)
      if (workingFile.steps?.length) {
        const validation = this.promptFileParser.validateWorkflowSteps(
          workingFile.steps,
          {
            parallelGroups: workingFile.parallelGroups,
            workflowProperties: workingFile,
            outerTemplate: workingFile.outerTemplate,
            // A draft or run may hold an inline workflow that is only named
            // so far, so a view or restore load accepts it with a diagnostic.
            // Loading it to run it, and authored loads, still refuse it.
            workingFile: !loadOptions.refuseEmptyInlineWorkflows,
            // An empty step is refused when the run starts or resumes, by
            // name and only while enabled and pending, so loading to run
            // does not reject one that is skipped or already settled.
            allowEmptySteps: true,
            // Run storage is where an inline body keeps its stable ids; the
            // flag above is off when loading to run, so it cannot carry this.
            runFile: true,
          }
        );
        if (!validation.valid) {
          const errorMessage = validation.errors.join(",");
          Log.error(
            "[PromptFileLoader] Working file validation failed:",
            errorMessage
          );
          throw new Error(`Working file validation failed: ${errorMessage}`);
        }
      }

      await this.validateAndReportCompatibility(workingFile);

      const queueState = this.promptQueue.getState();
      const isIdle = queueState.status === EXECUTION_STATES.IDLE;

      // Determine actual mode based on parameter and queue state
      let actualMode = mode;
      if (mode === PROMPT_FILE_RELOAD_MODES.AUTO) {
        actualMode = isIdle
          ? PROMPT_FILE_RELOAD_MODES.REPLACE
          : PROMPT_FILE_RELOAD_MODES.MERGE;
      }

      if (actualMode === PROMPT_FILE_RELOAD_MODES.REPLACE) {
        this.lastSchemaWarnings = [];
        // Scenario 1: Loading a different session (resume/auto-load)
        // Clear queue and restore full state including completed prompts, currentIndex, etc.
        Log.debug(
          `[PromptFileLoader] Restoring session from working file (${workingFile.steps?.length ?? 0} prompts, mode: ${mode}, preventRunningAutoStart: ${preventRunningAutoStart})`
        );
        await this.promptQueue.restoreFromWorkingFile(
          workingFilePath,
          preventRunningAutoStart,
          workspaceFolderPath
        );
        if (descriptor) {
          this.promptQueue.syncWorkflowName(descriptor.workflowName);
        }

        const dashboard = this.getDashboard();
        if (dashboard) {
          // Use original file basename when available; fall back to workflow name for ephemeral workflows
          const fileName = originalFilePath
            ? path.basename(originalFilePath)
            : descriptor?.workflowName || path.basename(workingFilePath);
          // Get the restored state to send accurate prompt info with runtime state
          const restoredState = this.promptQueue.getState();
          dashboard.updateSessionRestored(
            fileName,
            restoredState.steps,
            restoredState.results,
            restoredState.status,
            restoredState.currentIndex,
            restoredState.workflowName || undefined,
            workingFile.finalStep ?? null,
            this.promptQueue.getFinalStepRuntime()
          );
          // Deliberately no `definitionRevision`: this branch is a session
          // *replace* (resume/auto-load of a different session), not a replay.
          // The webview treats an untagged SESSION_RESTORED that carries a
          // revision as a replay of the currently displayed workflow — it then
          // preserves the view address and applies the regressive-snapshot
          // guard. Both are wrong here: the address belongs to the workflow
          // being navigated away from, and the revisions being compared come
          // from two unrelated workflows, so loading a lower-revision workflow
          // would be silently discarded. This path already reads its steps
          // straight from disk, so it has no staleness for a guard to catch.
        }
      } else {
        // Scenario 2: Queue extended during execution (MCP/append to same file)
        // Merge new prompts preserving state and send STEPS_EXTENDED
        Log.trace(
          `[PromptFileLoader] Merging prompts from working file (state: ${queueState.status}, mode: ${mode})`
        );
        const revisionBeforeMerge = queueState.definitionRevision;
        const newStepsCount = await this.promptQueue.mergeStepsFromDisk();
        // The merge also adopts another writer's newer revision (an MCP
        // edit/reorder adds no steps but still supersedes the client's
        // revision), so republish whenever either changed.
        const revisionAdvanced =
          this.promptQueue.getState().definitionRevision !==
          revisionBeforeMerge;

        const mergeDashboard = this.getDashboard();
        if ((newStepsCount > 0 || revisionAdvanced) && mergeDashboard) {
          // Get updated state after merge
          const updatedState = this.promptQueue.getState();
          Log.info(
            `[PromptFileLoader] Queue extended by ${newStepsCount} steps (total: ${updatedState.steps.length}, definitionRevision: ${updatedState.definitionRevision}). Sending STEPS_EXTENDED to dashboard.`
          );

          // send STEPS_EXTENDED message with updated step list
          mergeDashboard.updateStepsExtended(
            updatedState.steps,
            this.promptQueue.getWorkflowFile().finalStep ?? null,
            undefined,
            updatedState.definitionRevision,
            undefined,
            updatedState.parallelGroups
          );
        } else if (newStepsCount === 0) {
          Log.trace(
            "[PromptFileLoader] Working file changed but no new steps detected"
          );
        }
      }

      await this.warnAboutMissingWorkflowAssets(
        workingFile,
        workspaceFolderPath,
        originalFilePath
      );

      Log.trace(
        `[PromptFileLoader] Reloaded ${workingFile.steps?.length ?? 0} prompts from working file`
      );
    } catch (error) {
      Log.error("[PromptFileLoader] Failed to reload working file:", error);
      // Re-throw so caller knows the operation failed
      throw error;
    }
  }

  private async warnAboutMissingWorkflowAssets(
    workflow: PromptFile,
    workspaceFolderPath?: string,
    sourceDefinitionPath?: string
  ): Promise<void> {
    const promptTexts =
      typeof workflow.prompt === "string" ? [workflow.prompt] : [];
    promptTexts.push(
      ...(workflow.steps ?? [])
        .filter(
          (step): step is Extract<typeof step, { type?: "prompt" }> =>
            isPromptStep(step) &&
            typeof step === "object" &&
            step !== null &&
            "prompt" in step &&
            typeof step.prompt === "string"
        )
        .map((step) => step.prompt)
    );

    if (workflow.finalStep && "prompt" in workflow.finalStep) {
      const finalPrompt = workflow.finalStep.prompt;
      if (typeof finalPrompt === "string") {
        promptTexts.push(finalPrompt);
      }
    }

    const missingDirectories = await findMissingWorkflowAssetDirectories(
      promptTexts,
      workspaceFolderPath,
      sourceDefinitionPath
    );
    this.lastMissingAssetDirectories = missingDirectories;
    if (missingDirectories.length === 0) {
      return;
    }

    const message = `Workflow references missing exported assets: ${missingDirectories.join(
      ", "
    )}. Restore the sibling *.assets/ directory or use Save As to create a portable copy.`;
    const dedupeKey = JSON.stringify(missingDirectories);
    this.statusMessageReporter.report(
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      message,
      STATUS_MESSAGE_SEVERITY.WARNING,
      {
        liveDedupeKey: dedupeKey,
        persistDedupeKey: dedupeKey,
      }
    );
    Log.warn(`[PromptFileLoader] ctrlyoke: ${message}`);
  }

  private async validateAndReportCompatibility(
    workflow: PromptFile
  ): Promise<void> {
    if (!this.validateCompatibility) {
      this.lastMissingAssetDirectories = [];
      return;
    }
    const diagnostics = await this.validateCompatibility(workflow);
    this.onCompatibilityDiagnostics?.(diagnostics);
  }

  /**
   * Extract workflow-level ExecutionProperties from a parsed prompt file.
   * Type-safe access without `as any` casts — uses the known keys from ExecutionProperties.
   */
  private static extractWorkflowProperties(
    promptFile: PromptFile
  ): Record<string, unknown> {
    const updates: Record<string, unknown> = {};

    for (const key of WORKFLOW_PROPERTY_KEYS) {
      const value = promptFile[key];
      if (value !== undefined) {
        updates[key] = value;
      }
    }

    for (const key of [
      "vars",
      "conditions",
      "worktreePresets",
      "stepPresets",
      "finalStep",
    ] as const) {
      const value = promptFile[key];
      if (value !== undefined) {
        updates[key] = value;
      }
    }

    return updates;
  }

  /**
   * Build an object of default values from global settings for any
   * ExecutionProperties not already provided in `explicitValues`. Pure over
   * `source`: the live settings by default, or a run's stored snapshot
   * (`SnapshotSettingsSource`).
   */
  static populateSettingsDefaults(
    explicitValues: Record<string, unknown>,
    seedConditions = true,
    source: SettingsDefaultsSource = LIVE_SETTINGS_SOURCE
  ): Record<string, unknown> {
    const effectiveHarness =
      (explicitValues.harness as HarnessId | undefined) ??
      source.read(RUN_SETTINGS_SNAPSHOT_FIELDS.DEFAULT_HARNESS);

    const defaults: Record<string, unknown> = {};

    if (explicitValues.harness === undefined) {
      defaults.harness = effectiveHarness;
    }
    if (explicitValues.model === undefined) {
      defaults.model = source.read(F.MODEL_BY_HARNESS)[effectiveHarness];
    }
    if (explicitValues.executionMode === undefined) {
      defaults.executionMode = source.read(F.EXECUTION_MODE);
    }
    if (explicitValues.agent === undefined) {
      defaults.agent = normalizeAgentSelection(source.read(F.DEFAULT_AGENT));
    }
    if (explicitValues.skills === undefined) {
      defaults.skills = source.read(F.DEFAULT_SKILLS);
    }
    if (explicitValues.resumeSession === undefined) {
      defaults.resumeSession = source.read(F.RESUME_SESSION);
    }
    if (explicitValues.mcpServers === undefined) {
      defaults.mcpServers = source.read(F.MCP_SERVERS);
    }
    if (explicitValues.hooks === undefined) {
      defaults.hooks = source.read(F.HOOKS);
    }
    const library = source.read(F.CONDITION_PRESETS);
    const explicitConditions = explicitValues.conditions as
      Record<string, ConditionPreset> | undefined;
    let conditions: Readonly<Record<string, ConditionPreset>> | undefined =
      explicitConditions;
    if (seedConditions && explicitConditions === undefined) {
      const seeded = seedPresets(
        BUILT_IN_CONDITION_PRESETS,
        library,
        source.read(F.DEFAULT_CONDITION_PRESETS)
      );
      if (seeded.unknownNames.length)
        Log.warn(
          `[PromptFileLoader] Unknown default condition presets: ${seeded.unknownNames.join(", ")}`
        );
      if (Object.keys(seeded.presets).length) conditions = seeded.presets;
    }
    // A default that names a preset brings the preset with it, even into a
    // file's own `conditions` map, so the run's reference resolves there.
    const seedDefault = (
      key: "endCondition" | "preCondition",
      site: DefaultConditionSite,
      value: DefaultConditionSetting<DefaultConditionSite>
    ) => {
      if (explicitValues[key] !== undefined) return;
      const seeded = seedDefaultCondition(value, site, library, conditions);
      if (seeded.warning) Log.warn(`[PromptFileLoader] ${seeded.warning}`);
      defaults[key] = seeded.condition;
      conditions = seeded.conditions;
    };
    seedDefault(
      "endCondition",
      CONDITION_USE_SITES.END_CONDITION,
      source.read(F.DEFAULT_END_CONDITION)
    );
    seedDefault(
      "preCondition",
      CONDITION_USE_SITES.PRE_CONDITION,
      source.read(F.DEFAULT_PRE_CONDITION)
    );
    if (conditions !== explicitConditions) defaults.conditions = conditions;
    if (seedConditions && explicitValues.worktreePresets === undefined) {
      const seeded = seedPresets(
        BUILT_IN_WORKTREE_PRESETS,
        source.read(F.WORKTREE_PRESETS),
        source.read(F.DEFAULT_WORKTREE_PRESETS)
      );
      if (seeded.unknownNames.length)
        Log.warn(
          `[PromptFileLoader] Unknown default worktree presets: ${seeded.unknownNames.join(", ")}`
        );
      if (Object.keys(seeded.presets).length)
        defaults.worktreePresets = seeded.presets;
    }
    if (seedConditions && explicitValues.stepPresets === undefined) {
      const seeded = seedPresets(
        BUILT_IN_STEP_PRESETS,
        source.read(F.STEP_PRESETS),
        source.read(F.DEFAULT_STEP_PRESETS)
      );
      if (seeded.unknownNames.length)
        Log.warn(
          `[PromptFileLoader] Unknown default step presets: ${seeded.unknownNames.join(", ")}`
        );
      if (Object.keys(seeded.presets).length)
        defaults.stepPresets = seeded.presets;
    }
    if (explicitValues.priorContext === undefined) {
      defaults.priorContext = source.read(F.PRIOR_CONTEXT);
    }
    if (explicitValues.errorBehavior === undefined) {
      defaults.errorBehavior = source.read(F.ERROR_BEHAVIOR);
    }
    if (explicitValues.usageGuard === undefined) {
      defaults.usageGuard = source.read(F.USAGE_GUARD) ?? null;
    }
    if (explicitValues.additionalArgs === undefined) {
      defaults.additionalArgs = source.read(F.ADDITIONAL_ARGS_BY_HARNESS)[
        effectiveHarness
      ];
    }
    // toolPermissions requires sub-field merging: if mode is set but
    // allowedTools/deniedTools are missing, fill in defaults for the missing
    // sub-fields. null means none — don't seed. A fully-specified
    // object means nothing is missing — don't put anything in defaults.
    const explicitTP = explicitValues.toolPermissions as
      Record<string, unknown> | null | undefined;
    if (explicitTP !== null) {
      const base =
        typeof explicitTP === "object" && explicitTP ? explicitTP : {};
      const needsMode = base.mode === undefined;
      const needsAllowed = base.allowedTools === undefined;
      const needsDenied = base.deniedTools === undefined;
      if (needsMode || needsAllowed || needsDenied) {
        // Spread the authored object first so sub-fields this seeding does
        // not fill in (headlessApprovals, headlessApprovalTimeoutSec) survive.
        defaults.toolPermissions = {
          ...base,
          mode: needsMode ? source.read(F.TOOL_PERMISSION_MODE) : base.mode,
          allowedTools: needsAllowed
            ? source.read(F.ALLOWED_TOOLS)
            : base.allowedTools,
          deniedTools: needsDenied
            ? source.read(F.DENIED_TOOLS)
            : base.deniedTools,
        };
      }
    }

    return defaults;
  }
}
