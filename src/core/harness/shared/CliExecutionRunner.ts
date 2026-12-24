import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import type { CliEvent } from "../../../types/CliOutputTypes";
import {
  FAILURE_KINDS,
  FAILURE_SOURCES,
  CTRLYOKE_ENV_VARS,
  HARNESS_IDS,
  HEADLESS_SOURCE_MODES,
  HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC,
  HEADLESS_APPROVAL_MAX_TIMEOUT_MS,
  HEADLESS_APPROVAL_MIN_TIMEOUT_MS,
  HEADLESS_APPROVAL_POLICIES,
  INTERACTIVE_TERMINAL_MODES,
  PERMISSION_MODES,
  SESSION_AVAILABILITY,
  STATUS_MESSAGE_SEVERITY,
  type InteractiveTerminalMode,
} from "../../../types/DashboardConstants";
import { HARNESS_REPORTED_ERROR } from "./interfaces/INotificationMonitor";
import * as WorkflowPaths from "../../../utils/WorkflowPaths";
import { ConfigurationUtils } from "../../../utils/ConfigurationUtils";
import { getErrorMessage } from "../../../utils/ErrorUtils";
import { Log } from "../../../utils/Log";
import type { ResolvedProperties } from "../../../utils/SettingsPropertyResolver";
import { CliLogMonitor } from "../CliLogMonitor";
import { CliExecutionSession } from "./CliExecutionSession";
import { HarnessAdapterUtils } from "./HarnessAdapterUtils";
import type { CliFailureTracker } from "./CliFailureTracker";
import type { CollectedHeadlessResponse } from "./CliResponseCollector";
import {
  HeadlessLogTail,
  resolveHeadlessSourceMode,
  type HeadlessProcessResult,
  type HeadlessStreamingSource,
} from "./HeadlessLogTail";
import type { InteractiveSessionDiscovery } from "./CliInteractiveStartupCoordinator";
import type { IHarnessAdapter } from "./interfaces/IHarnessAdapter";
import { HookEventMonitor } from "./HookEventMonitor";
import type { CtrlYokeNotificationEvent } from "../../notifications/NotificationEventFactory";
import { configService } from "../../../config/CtrlYokeConfigService";
import {
  resolveHookNotificationPlan,
  serializeAwaitingInputRule,
} from "./HookNotificationPlan";
import type {
  CliExecutionTransportCoordinator,
  HeadlessControlTargetContext,
  StandaloneInteractiveProcess,
} from "./CliTransportCoordinator";
import type {
  HeadlessApprovalExecutionContext,
  HeadlessControlChannelContext,
} from "./IHeadlessControlChannel";
import type { InteractiveExitResult } from "../../../utils/CliProcessManager";
import type { CliResolvedCommand } from "./CliLauncherResolver";
import { AsyncMutex } from "./AsyncMutex";
import { InteractiveTurnStartWatchdog } from "./InteractiveTurnStartWatchdog";
import type { HookArtifact } from "../../notifications/NotificationEventFactory";
import { buildSessionResumeWarning } from "./SessionResumeWarning";
import { CliTransportError } from "./CliTransportError";
import type {
  ExecutionPlan,
  ExecutionPlanBuilder,
} from "./ExecutionPlanBuilder";

interface CliInteractiveStartupCoordinatorLike {
  resolveSession(params: {
    promptForDiscovery: string;
    startTime: Date;
    resolvedSessionId?: string;
    runId: string;
  }): Promise<InteractiveSessionDiscovery | null>;
}

interface CliResponseCollectorLike {
  collectHeadlessResponse(
    params: HeadlessProcessResult & {
      promptForSessionLog: string;
      executionStartTime: Date;
      resolvedSessionId?: string;
      label?: string;
      model?: string;
      workspaceRoot?: string;
    }
  ): Promise<CollectedHeadlessResponse>;
}

export interface CliExecutionRunnerDeps {
  provider: IHarnessAdapter;
  executionPlanBuilder: Pick<ExecutionPlanBuilder, "plan" | "apply">;
  transportCoordinator: CliExecutionTransportCoordinator;
  failureTracker: CliFailureTracker;
  factories: {
    createInteractiveStartupCoordinator: () => CliInteractiveStartupCoordinatorLike;
    createResponseCollector: () => CliResponseCollectorLike;
    cleanupTempFiles: (tempFilePaths: string[]) => Promise<void>;
  };
  runtimeState: {
    getWorkspaceRoot: () => string | undefined;
    getWorkspaceRoots?: () => readonly string[];
    getApprovedExternalRoots?: () => readonly string[];
    getExtensionPath: () => string;
    interactiveTerminal: InteractiveTerminalMode;
    isCancelling: () => boolean;
    setFailureReason: (reason: string) => void;
  };
  hostCallbacks: {
    onStreamingEvents: (events: CliEvent[]) => void;
    onResponseComplete: () => void;
    logResponse: (response: string, statistics?: string) => void;
    onContextWindowUpdate?: (used: number, size: number) => void;
    onNotificationEvent?: (event: CtrlYokeNotificationEvent) => void;
    onHookArtifact?: (artifact: HookArtifact) => void;
    onHeadlessPermissionWarning?: (
      toolPermissions: ResolvedProperties["toolPermissions"] | undefined,
      channelAnswersApprovalRequests: boolean,
      hasApprovalDashboard: boolean
    ) => void;
  };
}

/** State captured after a successful interactive execution, used by terminal reuse. */
export interface RunningTerminalContext {
  /** Absolute path to the session log file being monitored. */
  logPath: string;
  /** Claude / AI session ID (null if not yet extracted). */
  sessionId: string | null;
  /**
   * The resolved properties used when the process was spawned.
   * Terminal reuse compares these against the next prompt's resolved properties to
   * detect incompatible spawn-time config changes (model, permissions, hooks, etc.)
   * that would require a fresh process instead.
   */
  spawnedWith?: ResolvedProperties;
  /** The resolved session ID that was passed to the initial spawn (may differ from sessionId). */
  spawnedWithSessionId?: string;
  /** External permission state captured when this process was spawned. */
  externalPermissionIdentity?: string;
  /** External roots included in the process launch arguments. */
  launchedExternalRoots?: readonly string[];
  /** The terminal UI must not receive another turn after a native command/view. */
  reusable?: boolean;
  /** Mutable run/prompt identity read by hooks in this long-lived TUI process. */
  hookContextFile?: string;
}

/** Interactive native commands normally reveal a turn within a few seconds. */
export const INTERACTIVE_TURN_START_TIMEOUT_MS = {
  [HARNESS_IDS.CLAUDE_CLI]: 25_000,
  [HARNESS_IDS.CODEX_CLI]: 25_000,
  [HARNESS_IDS.QWEN_CLI]: 25_000,
  [HARNESS_IDS.COPILOT_CLI]: 25_000,
  [HARNESS_IDS.OPENCODE_CLI]: 25_000,
  [HARNESS_IDS.ANTIGRAVITY_CLI]: 25_000,
} as const;

interface ActiveTurnStartWatchdog {
  runId: string;
  promptIndex?: number;
  submittedAt: number;
  sessionId?: string;
  hookEvent: string;
  watchdog: InteractiveTurnStartWatchdog;
}

export class CliExecutionRunner {
  private static readonly TERMINAL_SEND_FOCUS_PULSE_COUNT = 2;
  private static readonly TERMINAL_SEND_PROMPT_CHUNK_SIZE = 256;
  private static readonly TERMINAL_SEND_FOCUS_SETTLE_DELAY_MS = 50;
  private static readonly TERMINAL_SEND_CHUNK_DELAY_MS = 20;
  private static readonly TERMINAL_SEND_PRE_SUBMIT_DELAY_MS = 200;
  private static readonly TERMINAL_SEND_SUBMIT_PULSE_COUNT = 2;
  private static readonly TERMINAL_SEND_SUBMIT_DELAY_MS = 75;

  /**
   * Context from the most recent successful interactive execution.
   * Set after `executeInTerminal` succeeds and cleared on reset/cancel.
   * When terminal reuse is active, the next prompt reuses this instead of spawning
   * a fresh PTY session.
   */
  private lastInteractiveContext?: RunningTerminalContext;
  private readonly persistedSessionIds = new WeakMap<
    CliExecutionSession,
    string
  >();
  /** Serializes complete turn writes for the PTY owned by this runner. */
  private readonly turnWriteMutex = new AsyncMutex();
  private activeTurnStartWatchdog?: ActiveTurnStartWatchdog;

  constructor(private readonly deps: CliExecutionRunnerDeps) {}

  async executeInteractive(
    session: CliExecutionSession,
    baseArgs: string[],
    resolvedCommand?: CliResolvedCommand,
    launchedExternalRoots?: readonly string[]
  ): Promise<boolean> {
    const result = await this.executeInTerminal(
      baseArgs,
      session,
      resolvedCommand,
      launchedExternalRoots
    );
    await this.persistResolvedSessionId(session, result.sessionId);

    if (
      result.success &&
      !session.effectiveSessionId &&
      this.deps.provider.extractSessionIdFromLogs
    ) {
      const logSessionId = await this.deps.provider.extractSessionIdFromLogs(
        session.promptForSessionLog,
        session.executionStartTime,
        this.deps.runtimeState.getWorkspaceRoot()
      );
      if (logSessionId) {
        await this.persistResolvedSessionId(session, logSessionId);
        Log.debug(
          `[CliExecutionRunner] Session ID from logs (interactive): ${logSessionId}`
        );
      }
    }

    return result.success;
  }

  /**
   * Returns true when there is a previous interactive context available for terminal reuse.
   * Callers should also check `getLastInteractiveContext()` to verify spawn-arg compatibility.
   */
  hasInteractiveContext(): boolean {
    return (
      this.lastInteractiveContext !== undefined &&
      this.lastInteractiveContext.reusable !== false
    );
  }

  /**
   * Returns the context captured from the most recent successful interactive execution,
   * or undefined if no prior interactive execution has completed.
   */
  getLastInteractiveContext(): RunningTerminalContext | undefined {
    return this.lastInteractiveContext;
  }

  /**
   * Clear the retained interactive context after its PTY has been intentionally
   * retired. Without this, a later run can incorrectly believe terminal reuse is
   * still available.
   */
  clearInteractiveContext(): void {
    this.lastInteractiveContext = undefined;
  }

  /** Preserve the session identity for resumeSession while forcing a fresh PTY. */
  markInteractiveContextNotReusable(): void {
    if (this.lastInteractiveContext) {
      this.lastInteractiveContext.reusable = false;
    }
  }

  /**
   * Execute the next prompt by sending it to the already-running PTY session.
   *
   * Terminal reuse skips PTY spawn and SessionStart waiting. It writes the prepared
   * prompt text directly into the TUI (as if the user typed it and pressed Enter),
   * then monitors the existing log file from the current time forward.
   *
   * Prerequisites: `hasInteractiveContext()` must return true and the PTY session
   * from the prior prompt must still be running.
   *
   * @returns `{ sent: false }` when the PTY is unavailable (caller should fall back).
   *          `{ sent: true, success }` when the send and monitoring completed.
   */
  async executeInRunningTerminal(
    session: CliExecutionSession
  ): Promise<{ sent: false } | { sent: true; success: boolean }> {
    if (!this.lastInteractiveContext) {
      Log.warn(
        "[CliExecutionRunner] Terminal reuse: no previous interactive context — PTY may not be running"
      );
      return { sent: false };
    }

    // A settled run may have deleted the hook files this live TUI re-reads.
    await this.deps.provider.restoreLiveProcessHookFiles?.();

    const runId = crypto.randomUUID();
    const notifyDir =
      this.deps.runtimeState.getWorkspaceRoot() &&
      this.deps.provider.notificationMonitor
        ? this.deps.provider.notificationMonitor.getNotificationDirectory(
            this.deps.runtimeState.getWorkspaceRoot()!
          )
        : undefined;
    let turnStartWatchdog: ActiveTurnStartWatchdog | undefined;
    let submittedAt: Date | undefined;
    const hookContextFile = this.lastInteractiveContext.hookContextFile;
    let hookMonitor: HookEventMonitor | undefined;
    if (notifyDir && hookContextFile) {
      this.writeHookTurnContext(hookContextFile, runId, session);
      session.addTempFilePath(hookContextFile);
      hookMonitor = new HookEventMonitor({
        runId,
        notifyDir,
        onEvent: this.deps.hostCallbacks.onNotificationEvent,
        onArtifact: (artifact) => {
          this.onTurnStartArtifact(artifact);
          this.deps.hostCallbacks.onHookArtifact?.(artifact);
        },
      });
      hookMonitor.start();
    }
    // Deliberately no provider.setRunId(runId) here: the live process keeps its
    // spawn-time CTRLYOKE_RUN_ID, and sidecars written from that environment
    // (OpenCode's `<runId>-subagents.jsonl`) stay under it. Only hook artifacts
    // follow the per-turn runId, through the hook context file.

    const written = await this.writeTurnToLivePty(
      session.promptArgument,
      () => {
        submittedAt = new Date();
        turnStartWatchdog = this.createTurnStartWatchdog(
          session,
          runId,
          submittedAt,
          this.lastInteractiveContext?.sessionId ?? undefined
        );
        this.activeTurnStartWatchdog = turnStartWatchdog;
      }
    );
    if (!written) {
      if (turnStartWatchdog) this.clearTurnStartWatchdog(turnStartWatchdog);
      hookMonitor?.stop();
      return { sent: false };
    }

    const startTime = submittedAt ?? new Date();

    this.deps.transportCoordinator.updateCurrentPtySessionMetadata?.(
      session.workflowContext
    );

    Log.info(
      `[CliExecutionRunner] Sent prompt to existing PTY session (${session.promptArgument.length} chars)`
    );

    try {
      await this.persistResolvedSessionId(
        session,
        this.lastInteractiveContext.sessionId ?? undefined
      );
      const result = await this.monitorLogFile(
        this.lastInteractiveContext.logPath,
        session,
        {
          sessionId: this.lastInteractiveContext.sessionId,
          startTime,
        },
        turnStartWatchdog?.watchdog
      );

      await this.persistResolvedSessionId(
        session,
        result.sessionId ?? this.lastInteractiveContext.sessionId ?? undefined
      );

      // Propagate any updated session ID into the running-terminal context for the next prompt.
      if (result.sessionId) {
        this.lastInteractiveContext.sessionId = result.sessionId;
      }

      return { sent: true, success: result.success };
    } finally {
      if (turnStartWatchdog) this.clearTurnStartWatchdog(turnStartWatchdog);
      hookMonitor?.stop();
      await this.deps.factories.cleanupTempFiles(session.tempFilePaths);
    }
  }

  /**
   * Write a complete prompt turn to the currently active interactive PTY.
   *
   * The mutex covers the complete focus, prompt, submit, and termination-check
   * sequence so concurrent callers cannot interleave input chunks.
   */
  async writeTurnToLivePty(
    text: string,
    onSubmit?: () => void
  ): Promise<boolean> {
    await this.turnWriteMutex.acquire();
    try {
      // Some TUIs (Copilot CLI confirmed) use focus tracking and only activate their
      // keyboard input handler after receiving the "focus-in" VT sequence (ESC [ I = \x1b[I).
      // Without it, the text and Enter are silently ignored even though the PTY write succeeds.
      // Prepending \x1b[I tells the TUI it has focus, enabling input acceptance.
      // TUIs that don't use focus tracking (Claude CLI) safely ignore the sequence.
      // "\r" (CR, 0x0D) is the submit key — same byte xterm.js sends when Enter is pressed.
      // "\n" (LF) acts as a newline in multi-line input boxes, NOT submit.
      // Send focus-in twice, then stream the prompt in smaller chunks so an idling
      // TUI has multiple chances to attach its input handler before the full prompt
      // arrives. Finally, send Enter twice because duplicate submits are benign
      // while an occasional dropped submit is not.
      const focusIn = "\x1b[I";
      const submit = "\r";
      const terminalPrompt =
        this.deps.provider.wrapTerminalPromptForPaste?.(text) ?? text;
      const promptChunks = this.chunkTerminalPrompt(
        terminalPrompt,
        CliExecutionRunner.TERMINAL_SEND_PROMPT_CHUNK_SIZE
      );
      Log.trace(
        `[reuse] writing focus-in pulses, ${promptChunks.length} prompt chunk(s), then submit pulses to PTY: ${JSON.stringify([focusIn, ...promptChunks, submit, submit])} hex=${Buffer.from(focusIn.repeat(CliExecutionRunner.TERMINAL_SEND_FOCUS_PULSE_COUNT) + terminalPrompt + submit.repeat(CliExecutionRunner.TERMINAL_SEND_SUBMIT_PULSE_COUNT)).toString("hex")}`
      );

      for (
        let pulse = 0;
        pulse < CliExecutionRunner.TERMINAL_SEND_FOCUS_PULSE_COUNT;
        pulse += 1
      ) {
        const focused =
          this.deps.transportCoordinator.writeToCurrentPtySession(focusIn);
        if (!focused) {
          Log.warn(
            "[CliExecutionRunner] Terminal reuse: PTY session not active — TUI may have exited"
          );
          return false;
        }
        await this.delay(
          CliExecutionRunner.TERMINAL_SEND_FOCUS_SETTLE_DELAY_MS
        );
      }

      for (const chunk of promptChunks) {
        const promptWritten =
          this.deps.transportCoordinator.writeToCurrentPtySession(chunk);
        if (!promptWritten) {
          Log.warn(
            "[CliExecutionRunner] Terminal reuse: PTY session not active — TUI may have exited"
          );
          return false;
        }
        await this.delay(CliExecutionRunner.TERMINAL_SEND_CHUNK_DELAY_MS);
      }

      await this.delay(CliExecutionRunner.TERMINAL_SEND_PRE_SUBMIT_DELAY_MS);

      for (
        let pulse = 0;
        pulse < CliExecutionRunner.TERMINAL_SEND_SUBMIT_PULSE_COUNT;
        pulse += 1
      ) {
        if (pulse === 0) onSubmit?.();
        const submitWritten =
          this.deps.transportCoordinator.writeToCurrentPtySession(submit);

        if (!submitWritten) {
          Log.warn(
            "[CliExecutionRunner] Terminal reuse: PTY session not active — TUI may have exited"
          );
          return false;
        }

        if (pulse < CliExecutionRunner.TERMINAL_SEND_SUBMIT_PULSE_COUNT - 1) {
          await this.delay(CliExecutionRunner.TERMINAL_SEND_SUBMIT_DELAY_MS);
        }
      }

      // Yield to the event loop so any pending PTY exit events from the prior prompt
      // can propagate before we commit to monitoring. Without this yield, writeToCurrentPtySession
      // can return true (currentPtySession is still set) even when the process has already
      // exited but its onExit callback hasn't fired yet. A single await tick is enough —
      // PTY onExit callbacks are macrotasks that fire in the next event loop iteration.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      if (this.deps.failureTracker.getPtyTermination()) {
        Log.warn(
          "[CliExecutionRunner] Terminal reuse: PTY process exited immediately after write — TUI does not accept prompts sent to a running terminal (prompt sent to dead process). Falling back to restart mode."
        );
        return false;
      }

      return true;
    } finally {
      this.turnWriteMutex.release();
    }
  }

  async executePlan(
    session: CliExecutionSession,
    plan: Pick<
      ExecutionPlan,
      "cliArgs" | "resolvedCommand" | "reasoningEffort"
    > &
      Partial<Pick<ExecutionPlan, "approvedExternalRoots">>,
    isInteractive: boolean
  ): Promise<boolean> {
    await this.persistSentReasoningEffort(session, plan.reasoningEffort?.level);
    return isInteractive
      ? this.executeInteractive(
          session,
          plan.cliArgs,
          plan.resolvedCommand,
          plan.approvedExternalRoots
        )
      : this.executeHeadless(
          session,
          plan.cliArgs,
          plan.resolvedCommand,
          plan.reasoningEffort?.application.turnParams
        );
  }

  async executeHeadless(
    session: CliExecutionSession,
    baseArgs: string[],
    resolvedCommand?: CliResolvedCommand,
    turnParams?: HeadlessControlChannelContext["turnParams"]
  ): Promise<boolean> {
    const source = await this.createHeadlessStreamingSource(session);
    const responseCallback = this.buildHeadlessResponseCallback(
      session,
      "",
      source?.logTail
    );
    const {
      runId,
      notifyDir,
      env: headlessEnv,
    } = this.buildHarnessProcessEnv(session);
    this.deps.provider.setRunId?.(runId, notifyDir);

    const hookMonitor =
      notifyDir && this.deps.hostCallbacks.onNotificationEvent
        ? new HookEventMonitor({
            runId,
            notifyDir,
            onEvent: (event) =>
              this.deps.hostCallbacks.onNotificationEvent!(event),
            onArtifact: this.deps.hostCallbacks.onHookArtifact,
          })
        : null;
    hookMonitor?.start();

    const deferTempFileCleanup =
      this.deps.provider.isRecoverableSessionError !== undefined;
    const workflowContext = session.workflowContext;
    const harnessId = this.deps.provider.config.harnessId;
    const controlTarget: HeadlessControlTargetContext | undefined =
      workflowContext?.instanceId && harnessId
        ? {
            workflowId: workflowContext.instanceId,
            stepIndex:
              workflowContext.terminalStepIndex ?? workflowContext.promptIndex,
            harnessId,
          }
        : undefined;
    const toolPermissions = session.resolvedProperties?.toolPermissions;
    const approvalPolicy =
      toolPermissions?.headlessApprovals ?? HEADLESS_APPROVAL_POLICIES.DENY;
    const configuredTimeoutValue = toolPermissions?.headlessApprovalTimeoutSec;
    const configuredTimeoutSec =
      typeof configuredTimeoutValue === "number" &&
      Number.isFinite(configuredTimeoutValue)
        ? configuredTimeoutValue
        : HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC;
    const configuredTimeoutMs = Math.max(
      HEADLESS_APPROVAL_MIN_TIMEOUT_MS,
      Math.min(configuredTimeoutSec * 1000, HEADLESS_APPROVAL_MAX_TIMEOUT_MS)
    );
    const useApprovalControl =
      approvalPolicy === HEADLESS_APPROVAL_POLICIES.ASK &&
      (toolPermissions?.mode === PERMISSION_MODES.CUSTOM ||
        toolPermissions?.mode === PERMISSION_MODES.AUTO);
    const harnessTimeoutMs = useApprovalControl
      ? await this.deps.provider.resolveHeadlessApprovalTimeoutMs?.(
          configuredTimeoutMs
        )
      : undefined;
    const approvalContext: HeadlessApprovalExecutionContext = {
      approvalPolicy,
      approvalTimeoutMs: Math.max(
        HEADLESS_APPROVAL_MIN_TIMEOUT_MS,
        Math.min(harnessTimeoutMs ?? configuredTimeoutMs, configuredTimeoutMs)
      ),
      useApprovalControl,
      requestApproval: workflowContext?.requestHeadlessApproval,
      suppressPermissionWarning:
        workflowContext?.suppressHeadlessPermissionWarning === true,
      onPermissionWarning: (
        channelAnswersApprovalRequests,
        hasApprovalDashboard,
        suppressWarning
      ) => {
        if (suppressWarning) return;
        this.deps.hostCallbacks.onHeadlessPermissionWarning?.(
          session.resolvedProperties?.toolPermissions,
          channelAnswersApprovalRequests,
          hasApprovalDashboard
        );
      },
    };
    // Whether anything reported an effective effort during this execution.
    let effortReported = false;
    const reportEffort = (level: string): void => {
      effortReported = true;
      this.persistEffectiveReasoningEffort(session, level);
    };
    const executeWithRecovery = async (
      args: string[],
      activeSource: HeadlessStreamingSource | undefined,
      activeCallback: (result: {
        stdout: string;
        stderr: string;
        exitCode: number;
        headlessLogTail?: HeadlessLogTail;
      }) => Promise<boolean>,
      command?: CliResolvedCommand
    ): Promise<boolean> => {
      try {
        return await this.deps.transportCoordinator.executeHeadless(
          args,
          session.promptArgument,
          session.tempFilePaths,
          activeCallback,
          headlessEnv,
          activeSource,
          command,
          session.resolvedProperties?.secrets,
          deferTempFileCleanup,
          controlTarget,
          approvalContext,
          {
            sessionId: HarnessAdapterUtils.shouldResumeSession(
              session.resolvedProperties?.resumeSession,
              session.resolvedSessionId
            )
              ? session.resolvedSessionId
              : undefined,
            imageFilePaths: session.imageFileRefs,
            workspaceRoot: this.deps.runtimeState.getWorkspaceRoot(),
            turnParams,
            onEffectiveReasoningEffort: reportEffort,
          }
        );
      } catch (error) {
        if (
          error instanceof CliTransportError &&
          error.failureKind === FAILURE_KINDS.SESSION_REJECTED &&
          deferTempFileCleanup
        ) {
          const rejectedSessionId = session.resolvedSessionId;
          session.workflowContext?.reportStatusMessage?.(
            buildSessionResumeWarning(
              session.workflowContext.promptIndex,
              this.deps.provider.config.harnessId,
              SESSION_AVAILABILITY.MISSING
            ),
            STATUS_MESSAGE_SEVERITY.WARNING
          );
          Log.warn(
            `[CliExecutionRunner] ${this.deps.provider.config.displayName} rejected session ID "${rejectedSessionId}". Retrying without resume flag.`
          );

          // The rejected ID must not be reused by later steps, even if retry
          // planning or the fresh launch fails before discovering a new ID.
          session.clearResolvedSessionId();
          await this.clearPersistedSessionId(session);

          const retrySession = new CliExecutionSession({
            prompt: session.prompt,
            workflowContext: session.workflowContext,
            resolvedProperties: session.resolvedProperties,
            resolvedSessionId: undefined,
            executionStartTime: session.executionStartTime,
          });
          retrySession.preparePrompt(
            session.promptArgument,
            [...session.promptFilePaths],
            session.imageFileRefs,
            session.attachedSkills
          );
          const retryPlan =
            await this.deps.executionPlanBuilder.plan(retrySession);
          await this.deps.executionPlanBuilder.apply(retryPlan);
          for (const tempFilePath of retryPlan.tempFilePaths) {
            session.addTempFilePath(tempFilePath);
          }
          for (const tempFilePath of retryPlan.deferredHookEnvironmentFilePaths) {
            session.addDeferredHookEnvironmentFilePath(tempFilePath);
          }
          await this.persistSentReasoningEffort(
            session,
            retryPlan.reasoningEffort?.level
          );

          const retryCallback = this.buildHeadlessResponseCallback(
            session,
            " (retry)",
            undefined
          );

          // The old session's log is not a source for the fresh session.
          return await this.deps.transportCoordinator.executeHeadless(
            retryPlan.cliArgs,
            session.promptArgument,
            session.tempFilePaths,
            retryCallback,
            headlessEnv,
            undefined,
            retryPlan.resolvedCommand,
            session.resolvedProperties?.secrets,
            true,
            controlTarget,
            approvalContext,
            {
              imageFilePaths: session.imageFileRefs,
              turnParams: retryPlan.reasoningEffort?.application.turnParams,
              onEffectiveReasoningEffort: reportEffort,
            }
          );
        }

        throw error;
      }
    };

    const unbindEffort = this.bindEffectiveReasoningEffort(
      session,
      reportEffort
    );
    try {
      const success = await executeWithRecovery(
        baseArgs,
        source,
        responseCallback,
        resolvedCommand
      );
      if (!effortReported && source?.mode === HEADLESS_SOURCE_MODES.STDOUT) {
        await this.readEffectiveReasoningEffortFromSessionLog(
          session,
          reportEffort
        );
      }
      hookMonitor?.stop();
      if (!success && this.deps.runtimeState.isCancelling()) {
        this.deps.runtimeState.setFailureReason("Stopped by user");
      }
      return success;
    } catch (error) {
      hookMonitor?.stop();
      if (
        error instanceof CliTransportError &&
        error.failureKind === FAILURE_KINDS.HARNESS_NOT_INSTALLED
      ) {
        session.updateFailure(error.failureKind, error.message);
        this.deps.runtimeState.setFailureReason(
          this.deps.failureTracker.markHarnessNotInstalled(error.message)
        );
        return false;
      }
      if (
        error instanceof CliTransportError &&
        error.failureKind === FAILURE_KINDS.TIMEOUT
      ) {
        session.updateFailure(error.failureKind, error.message);
        this.deps.runtimeState.setFailureReason(
          this.deps.failureTracker.markTimeout(error.message)
        );
        return false;
      }
      Log.error("[CliExecutionRunner] Headless execution error", error);
      this.deps.runtimeState.setFailureReason(getErrorMessage(error));
      return false;
    } finally {
      unbindEffort();
      if (deferTempFileCleanup) {
        await this.deps.factories.cleanupTempFiles(session.tempFilePaths);
      }
    }
  }

  /**
   * Environment every harness process gets, whichever transport launches it.
   * Harnesses whose completion hook reads its notification directory from the
   * environment (the OpenCode plugin) cannot signal completion without
   * `CTRLYOKE_NOTIFY_DIR`, so a transport that omits it waits forever.
   */
  private buildHarnessProcessEnv(
    session: CliExecutionSession,
    options: { includeTurnContext?: boolean } = {}
  ): {
    runId: string;
    notifyDir: string | undefined;
    hookContextFile?: string;
    env: Record<string, string>;
  } {
    const runId = crypto.randomUUID();
    const env: Record<string, string> = {
      CTRLYOKE_RUN_ID: runId,
      ...this.buildHookEnvVars(session),
    };
    const workingFilePath = session.workflowContext?.workingFilePath;
    if (workingFilePath) {
      env[CTRLYOKE_ENV_VARS.WORKING_FILE] = WorkflowPaths.agentWorkingFilePath(
        workingFilePath
      ).replace(/\\/g, "/");
    }
    if (ConfigurationUtils.isDiagnosticLogsEnabled()) {
      env.CTRLYOKE_DIAGNOSTIC_LOGS = "true";
    }
    const workspaceRoot = this.deps.runtimeState.getWorkspaceRoot();
    const notifyDir =
      workspaceRoot && this.deps.provider.notificationMonitor
        ? this.deps.provider.notificationMonitor.getNotificationDirectory(
            workspaceRoot
          )
        : undefined;
    if (notifyDir) {
      env.CTRLYOKE_NOTIFY_DIR = notifyDir;
    }
    const hookContextFile =
      options.includeTurnContext && notifyDir
        ? path.join(notifyDir, `${runId}-turn-context.json`)
        : undefined;
    if (hookContextFile) {
      env[CTRLYOKE_ENV_VARS.HOOK_CONTEXT_FILE] = hookContextFile;
      this.writeHookTurnContext(hookContextFile, runId, session);
      session.addTempFilePath(hookContextFile);
    }
    return { runId, notifyDir, hookContextFile, env };
  }

  private writeHookTurnContext(
    filePath: string,
    runId: string,
    session: CliExecutionSession
  ): void {
    const workflowContext = session.workflowContext;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        runId,
        promptIndex: workflowContext?.promptIndex ?? 0,
        promptName:
          workflowContext?.allPrompts[workflowContext.promptIndex]?.name ?? "",
        workflowId: workflowContext?.instanceId ?? "",
        workflowName: workflowContext?.workflowName ?? "",
      })
    );
  }

  private createTurnStartWatchdog(
    session: CliExecutionSession,
    runId: string,
    submittedAt: Date,
    sessionId?: string
  ): ActiveTurnStartWatchdog | undefined {
    const harnessId = this.deps.provider.config.harnessId;
    const hookEvent =
      this.deps.provider.notificationMonitor?.getTurnStartHookEvent?.();
    if (!harnessId || !hookEvent) return undefined;

    return {
      runId,
      promptIndex: session.workflowContext?.promptIndex,
      submittedAt: submittedAt.getTime(),
      sessionId,
      hookEvent,
      watchdog: new InteractiveTurnStartWatchdog(
        INTERACTIVE_TURN_START_TIMEOUT_MS[harnessId]
      ),
    };
  }

  private onTurnStartArtifact(artifact: HookArtifact): void {
    const active = this.activeTurnStartWatchdog;
    if (
      !active ||
      artifact.runId !== active.runId ||
      artifact.hookEvent !== active.hookEvent ||
      artifact.timestamp < active.submittedAt ||
      (active.promptIndex !== undefined &&
        artifact.promptIndex !== active.promptIndex) ||
      (active.sessionId &&
        artifact.sessionId &&
        artifact.sessionId !== active.sessionId)
    ) {
      return;
    }
    active.watchdog.signal();
  }

  private clearTurnStartWatchdog(active: ActiveTurnStartWatchdog): void {
    active.watchdog.cancel();
    if (this.activeTurnStartWatchdog === active) {
      this.activeTurnStartWatchdog = undefined;
    }
  }

  private buildHookEnvVars(
    session: CliExecutionSession
  ): Record<string, string> {
    const ctx = session.workflowContext;
    const env: Record<string, string> = {};
    const harnessId = this.deps.provider.config.harnessId;
    const notificationPlan = resolveHookNotificationPlan(
      harnessId,
      configService.getAll().notifications,
      { hooksDisabled: ctx?.resolvedProperties?.hooks === null }
    );
    const emittedEvents = new Set(notificationPlan.emitRawEvents);
    // Busy events reach the hook-artifact stream (attention); whether they
    // also notify is decided by the user's settings in buildHookNotificationEvent.
    for (const event of notificationPlan.busyEvents) emittedEvents.add(event);
    const turnStartEvent =
      this.deps.provider.notificationMonitor?.getTurnStartHookEvent?.();
    if (turnStartEvent && ctx?.resolvedProperties?.hooks !== null) {
      emittedEvents.add(turnStartEvent);
    }
    if (emittedEvents.size > 0) {
      env.CTRLYOKE_NOTIFY_HOOK_EVENTS = [...emittedEvents].join(",");
    }
    if (notificationPlan.awaitingInput) {
      env[CTRLYOKE_ENV_VARS.NOTIFY_AWAITING_INPUT] = serializeAwaitingInputRule(
        notificationPlan.awaitingInput
      );
    }

    if (ctx?.instanceId) {
      env.CTRLYOKE_WORKFLOW_ID = ctx.instanceId;
    }
    if (ctx?.workflowName) {
      env.CTRLYOKE_WORKFLOW_NAME = ctx.workflowName;
    }
    if (ctx !== undefined) {
      env.CTRLYOKE_PROMPT_INDEX = String(ctx.promptIndex);
      if (ctx.stepTarget) {
        env[CTRLYOKE_ENV_VARS.STEP_TARGET] = ctx.stepTarget;
      }
      const promptName = ctx.allPrompts[ctx.promptIndex]?.name;
      if (promptName) {
        env.CTRLYOKE_PROMPT_NAME = promptName;
      }
      const parallelGroupId = ctx.workflowFile?.parallelGroups?.find(
        (group) =>
          ctx.promptIndex >= group.startIndex &&
          ctx.promptIndex <= group.endIndex
      )?.id;
      if (parallelGroupId) {
        env.CTRLYOKE_PARALLEL_GROUP_ID = parallelGroupId;
      }
    }
    const workspaceRoot = this.deps.runtimeState.getWorkspaceRoot();
    if (workspaceRoot) {
      env.CTRLYOKE_WORKSPACE_ROOT = workspaceRoot;
    }
    if (harnessId) {
      env.CTRLYOKE_HARNESS_ID = harnessId;
    }
    return env;
  }

  /**
   * Run one interactive turn. The two hosts differ only in how the harness TUI
   * is launched: VS Code spawns it in an embedded PTY, the standalone CLI hands
   * it the user's own terminal. Everything after the spawn (session-log
   * discovery, session-ID persistence, and `CliLogMonitor`, which owns
   * completion, the streamed events, the response and usage) is shared, so a
   * CLI-run interactive step records the same attempt the dashboard does.
   */
  private async executeInTerminal(
    args: string[],
    session: CliExecutionSession,
    resolvedCommand?: CliResolvedCommand,
    launchedExternalRoots?: readonly string[]
  ): Promise<{ success: boolean; sessionId?: string }> {
    const usesInheritedStdio =
      this.deps.runtimeState.interactiveTerminal ===
      INTERACTIVE_TERMINAL_MODES.INHERIT_STDIO;

    // Hoisted so the `finally` block below can always stop it — an exception
    // thrown between start() and the previous inline stop() calls (e.g. from
    // startInteractiveProcess or resolveSession) used to leak this interval
    // forever, since the catch block never reached hookMonitor.stop().
    let hookMonitor: HookEventMonitor | null = null;
    let standaloneProcess: StandaloneInteractiveProcess | undefined;

    try {
      if (!this.deps.provider.logParser) {
        Log.error(
          "[CliExecutionRunner] Harness does not support log file monitoring"
        );
        return { success: false };
      }

      const startTime = new Date();
      Log.trace(
        `[CliExecutionRunner] Recording start time: ${startTime.toISOString()}`
      );

      this.removeStaleStopNotification(session);

      const {
        runId,
        notifyDir,
        hookContextFile,
        env: terminalEnv,
      } = this.buildHarnessProcessEnv(session, { includeTurnContext: true });
      this.deps.provider.setRunId?.(runId, notifyDir);

      hookMonitor = notifyDir
        ? new HookEventMonitor({
            runId,
            notifyDir,
            onEvent: this.deps.hostCallbacks.onNotificationEvent,
            onArtifact: (artifact) => {
              this.onTurnStartArtifact(artifact);
              this.deps.hostCallbacks.onHookArtifact?.(artifact);
            },
          })
        : null;
      const turnStartWatchdog = this.createTurnStartWatchdog(
        session,
        runId,
        startTime,
        session.resolvedSessionId
      );
      this.activeTurnStartWatchdog = turnStartWatchdog;
      hookMonitor?.start();

      if (usesInheritedStdio) {
        standaloneProcess =
          await this.deps.transportCoordinator.startStandaloneInteractiveProcess(
            args,
            session.promptArgument,
            terminalEnv,
            resolvedCommand,
            session.resolvedProperties?.secrets
          );
        // The VS Code PTY reports its exit through CliIntegration's
        // `onPtyExit`; an inherited process reports it here. Either way the
        // failure tracker is what stops discovery and log monitoring when the
        // TUI ends before signalling completion. A kill ctrlyoke requested is
        // a teardown, not an exit to react to.
        void standaloneProcess.exit.then((exit) => {
          if (!exit.terminatedByManager) {
            this.deps.failureTracker.capturePtyExit(exit.exitCode ?? -1, []);
          }
        });
      } else {
        await this.deps.transportCoordinator.startInteractiveProcess(
          args,
          session.promptArgument,
          session.workflowContext,
          terminalEnv,
          resolvedCommand
        );
      }

      const startupCoordinator =
        this.deps.factories.createInteractiveStartupCoordinator();
      const discovery = await startupCoordinator.resolveSession({
        promptForDiscovery: session.promptForSessionLog,
        startTime,
        resolvedSessionId: session.resolvedSessionId,
        runId,
      });

      if (!discovery) {
        return { success: false };
      }

      // Capture context for potential terminal-reuse follow-up prompts. A
      // standalone TUI is ended after every turn, so it leaves nothing to
      // send into.
      const runningTerminalContext: RunningTerminalContext | undefined =
        usesInheritedStdio
          ? undefined
          : {
              logPath: discovery.logPath,
              sessionId: discovery.sessionId,
              spawnedWith: session.resolvedProperties,
              spawnedWithSessionId: session.resolvedSessionId,
              externalPermissionIdentity:
                this.deps.provider.getExternalPermissionIdentity?.(),
              launchedExternalRoots,
              hookContextFile,
            };
      this.lastInteractiveContext = runningTerminalContext;

      await this.persistResolvedSessionId(
        session,
        discovery.sessionId ?? undefined
      );

      const result = await this.monitorLogFile(
        discovery.logPath,
        session,
        {
          sessionId: discovery.sessionId,
          startTime,
        },
        turnStartWatchdog?.watchdog
      );

      // Keep the running-terminal context in sync with the latest session ID in case
      // the log monitor extracted a new one during this run.
      if (runningTerminalContext && result.sessionId) {
        runningTerminalContext.sessionId = result.sessionId;
      }

      return result;
    } catch (error) {
      Log.error("[CliExecutionRunner] Interactive execution error", error);
      this.deps.runtimeState.setFailureReason(getErrorMessage(error));
      if (usesInheritedStdio) {
        return { success: false };
      }
      throw error;
    } finally {
      hookMonitor?.stop();
      if (this.activeTurnStartWatchdog) {
        this.clearTurnStartWatchdog(this.activeTurnStartWatchdog);
      }
      if (standaloneProcess) {
        // The stop hook ends the turn, not the TUI. End it here and wait, so
        // the terminal is the CLI's again before the next step writes to it.
        this.reportStandaloneLaunchFailure(
          session,
          standaloneProcess.command,
          await standaloneProcess.terminate()
        );
      }
      await this.deps.factories.cleanupTempFiles(session.tempFilePaths);
    }
  }

  /**
   * A harness that could not be launched at all (spawn `ENOENT`) reaches
   * discovery as a bare process exit. Name the real cause instead, as headless
   * execution does.
   */
  private reportStandaloneLaunchFailure(
    session: CliExecutionSession,
    command: string,
    exit: InteractiveExitResult
  ): void {
    if (exit.error === undefined || exit.terminatedByManager) {
      return;
    }
    const message = `${command} could not be started: ${exit.error}`;
    session.updateFailure(FAILURE_KINDS.HARNESS_NOT_INSTALLED, message);
    this.deps.runtimeState.setFailureReason(
      this.deps.failureTracker.markHarnessNotInstalled(message)
    );
  }

  /**
   * A resumed session's previous stop notification would otherwise read as
   * this turn's completion as soon as monitoring starts.
   */
  private removeStaleStopNotification(session: CliExecutionSession): void {
    if (!session.resolvedSessionId || !this.deps.provider.notificationMonitor) {
      return;
    }
    const workspaceRoot = this.deps.runtimeState.getWorkspaceRoot();
    if (!workspaceRoot) {
      return;
    }
    const staleStopFile = path.join(
      this.deps.provider.notificationMonitor.getNotificationDirectory(
        workspaceRoot
      ),
      `${session.resolvedSessionId}-stop.json`
    );
    if (!fs.existsSync(staleStopFile)) {
      return;
    }
    try {
      fs.unlinkSync(staleStopFile);
      Log.trace(
        `[CliExecutionRunner] Cleaned up stale stop notification for session ${session.resolvedSessionId.substring(0, 8)}`
      );
    } catch {
      // Ignore cleanup failures for stale stop files.
    }
  }

  private async monitorLogFile(
    logPath: string,
    session: CliExecutionSession,
    params: { sessionId: string | null; startTime: Date },
    turnStartWatchdog?: InteractiveTurnStartWatchdog
  ): Promise<{
    success: boolean;
    sessionId?: string;
    noTurnStarted?: boolean;
  }> {
    const monitor = new CliLogMonitor({
      logParser: this.deps.provider.logParser!,
      notificationMonitor: this.deps.provider.notificationMonitor,
      turnStartWatchdog,
      runtimeState: {
        getWorkspaceRoot: this.deps.runtimeState.getWorkspaceRoot,
        isCancelling: this.deps.runtimeState.isCancelling,
        isPtyTerminated: () => this.deps.failureTracker.getPtyTermination(),
      },
      hostCallbacks: this.deps.hostCallbacks,
    });

    const unbindEffort = this.bindEffectiveReasoningEffort(session);
    let result: Awaited<ReturnType<CliLogMonitor["monitor"]>>;
    try {
      result = await monitor.monitor(
        logPath,
        params.sessionId,
        params.startTime,
        session.resolvedProperties?.model ?? "",
        session.promptArgument
      );
    } finally {
      unbindEffort();
    }

    if (result.parsedOutput) {
      session.updateParsedOutput(result.parsedOutput);
    }
    if (result.cliResult) {
      session.updateResult(result.cliResult);
    }
    if (result.failureKind || result.failureMessage) {
      session.updateFailure(result.failureKind, result.failureMessage);
    }

    await this.persistResolvedSessionId(session, result.sessionId);

    if (result.noTurnStarted) {
      this.markInteractiveContextNotReusable();
      await session.workflowContext?.markNoTurnStarted?.();
    }

    if (result.failureKind === FAILURE_KINDS.PROCESS_EXIT) {
      const exitCode = result.processExited?.exitCode ?? -1;
      this.deps.runtimeState.setFailureReason(
        this.deps.failureTracker.markProcessExit(
          exitCode,
          result.failureMessage ??
            `CLI process exited unexpectedly (exit code ${exitCode})`
        )
      );
    } else if (result.failureKind === FAILURE_KINDS.HARNESS_ERROR) {
      this.deps.runtimeState.setFailureReason(
        this.deps.failureTracker.markHarnessError(
          result.failureMessage ?? HARNESS_REPORTED_ERROR,
          result.failureDetail,
          result.failureSource
        )
      );
    } else if (result.failureKind === FAILURE_KINDS.TIMEOUT) {
      this.deps.runtimeState.setFailureReason(
        this.deps.failureTracker.markTimeout(
          result.failureMessage ?? "Log monitoring timeout",
          result.failureDetail
        )
      );
    } else if (result.failureKind === FAILURE_KINDS.UNKNOWN) {
      this.deps.runtimeState.setFailureReason(
        this.deps.failureTracker.markUnknownFailure(
          result.failureMessage ?? "CLI execution failed",
          result.failureSource
        )
      );
    }

    return {
      success: result.success,
      sessionId: result.sessionId,
      ...(result.noTurnStarted ? { noTurnStarted: true } : {}),
    };
  }

  private buildHeadlessResponseCallback(
    session: CliExecutionSession,
    label: string = "",
    headlessLogTail?: HeadlessLogTail
  ): (result: HeadlessProcessResult) => Promise<boolean> {
    const responseCollector = this.deps.factories.createResponseCollector();

    return async (result) => {
      if (
        !result.interrupted &&
        result.exitCode !== 0 &&
        !result.terminationSignal &&
        session.resolvedSessionId !== undefined &&
        this.deps.provider.isRecoverableSessionError?.(result)
      ) {
        throw new CliTransportError(
          result.stderr,
          FAILURE_KINDS.SESSION_REJECTED,
          undefined,
          FAILURE_SOURCES.HEADLESS_PARSE
        );
      }

      if (ConfigurationUtils.shouldLogRawCliOutput()) {
        Log.trace(
          `[${this.deps.provider.config.displayName} FINAL STDOUT${label}]:\n${result.stdout}`
        );
        if (result.stderr) {
          Log.trace(
            `[${this.deps.provider.config.displayName} FINAL STDERR${label}]:\n${result.stderr}`
          );
        }
      }

      const collected = await responseCollector.collectHeadlessResponse({
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        terminationSignal: result.terminationSignal,
        terminatedByManager: result.terminatedByManager,
        interrupted: result.interrupted,
        promptForSessionLog: session.promptForSessionLog,
        executionStartTime: session.executionStartTime,
        resolvedSessionId: session.resolvedSessionId,
        label,
        model: session.resolvedProperties?.model ?? "",
        workspaceRoot: this.deps.runtimeState.getWorkspaceRoot(),
        headlessLogTail: result.headlessLogTail ?? headlessLogTail,
      });

      session.recordHeadlessResponse(collected);
      await this.persistResolvedSessionId(
        session,
        collected.extractedSessionId ??
          collected.parsedOutput?.metadata.sessionId
      );
      if (!collected.success) {
        if (collected.failureKind === FAILURE_KINDS.PROCESS_EXIT) {
          this.deps.runtimeState.setFailureReason(
            this.deps.failureTracker.markProcessExit(
              result.exitCode,
              collected.failureMessage ||
                collected.cliResult.error ||
                `Process exited with code ${result.exitCode}`
            )
          );
        } else if (collected.failureKind === FAILURE_KINDS.HARNESS_ERROR) {
          this.deps.runtimeState.setFailureReason(
            this.deps.failureTracker.markHarnessError(
              collected.failureMessage ||
                collected.cliResult.error ||
                HARNESS_REPORTED_ERROR
            )
          );
        } else if (collected.failureKind === FAILURE_KINDS.TIMEOUT) {
          this.deps.runtimeState.setFailureReason(
            this.deps.failureTracker.markTimeout(
              collected.failureMessage ||
                collected.cliResult.error ||
                "Headless CLI execution timed out"
            )
          );
        } else if (collected.failureKind === FAILURE_KINDS.USER_CANCELLED) {
          this.deps.runtimeState.setFailureReason(
            this.deps.failureTracker.markUserCancelled(
              collected.failureMessage ||
                collected.cliResult.error ||
                "Harness process was terminated"
            )
          );
        } else if (collected.failureKind === FAILURE_KINDS.UNKNOWN) {
          this.deps.runtimeState.setFailureReason(
            this.deps.failureTracker.markUnknownFailure(
              collected.failureMessage ||
                collected.cliResult.error ||
                "Headless CLI execution failed"
            )
          );
        } else if (result.exitCode !== 0) {
          this.deps.runtimeState.setFailureReason(
            this.deps.failureTracker.markProcessExit(
              result.exitCode,
              collected.failureMessage ||
                collected.cliResult.error ||
                `Process exited with code ${result.exitCode}`
            )
          );
        } else {
          this.deps.runtimeState.setFailureReason(
            this.deps.failureTracker.markUnknownFailure(
              collected.failureMessage ||
                collected.cliResult.error ||
                "Headless CLI execution failed"
            )
          );
        }
      }
      return collected.success;
    };
  }

  private async createHeadlessStreamingSource(
    session: CliExecutionSession
  ): Promise<HeadlessStreamingSource | undefined> {
    const parser = this.deps.provider.logParser;
    const executionMode = await this.deps.provider.getHeadlessSourceMode?.(
      session.resolvedProperties?.toolPermissions?.mode
    );
    const mode = resolveHeadlessSourceMode(this.deps.provider, executionMode);
    if (!parser || !mode) {
      return undefined;
    }

    const model = session.resolvedProperties?.model ?? "";
    if (
      mode === HEADLESS_SOURCE_MODES.STDOUT &&
      this.deps.provider.parseHeadlessStdout
    ) {
      return {
        parser,
        mode,
        parseStdout: this.deps.provider.parseHeadlessStdout.bind(
          this.deps.provider
        ),
        model,
      };
    }

    if (mode === HEADLESS_SOURCE_MODES.LOG) {
      return {
        parser,
        mode,
        model,
        logTail: new HeadlessLogTail({
          parser,
          promptText: session.promptForSessionLog,
          startTime: session.executionStartTime,
          resolvedSessionId: session.resolvedSessionId,
          onSessionIdResolved: (sessionId) => {
            void this.persistResolvedSessionId(session, sessionId);
          },
          workspaceRoot: this.deps.runtimeState.getWorkspaceRoot(),
          model,
          extractSessionIdFromStdout:
            this.deps.provider.extractSessionIdFromStdout?.bind(
              this.deps.provider
            ),
          onStdoutChunkObserved: this.deps.provider.observeHeadlessStdout?.bind(
            this.deps.provider
          ),
          onStdoutEnded: this.deps.provider.finishHeadlessStdout?.bind(
            this.deps.provider
          ),
          deferSubagentFollowerStop: true,
          extractSessionIdFromLogs:
            this.deps.provider.extractSessionIdFromLogs?.bind(
              this.deps.provider
            ),
          onStreamingEvents: this.deps.hostCallbacks.onStreamingEvents,
          onContextWindowUpdate: this.deps.hostCallbacks.onContextWindowUpdate,
        }),
      };
    }

    return undefined;
  }

  private chunkTerminalPrompt(prompt: string, chunkSize: number): string[] {
    if (prompt.length <= chunkSize) {
      return [prompt];
    }

    const chunks: string[] = [];
    for (let index = 0; index < prompt.length; index += chunkSize) {
      chunks.push(prompt.slice(index, index + chunkSize));
    }
    return chunks;
  }

  private async delay(ms: number): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
  }

  /** Persist the plan's decision before the harness can report an effective level. */
  private async persistSentReasoningEffort(
    session: CliExecutionSession,
    level: string | undefined
  ): Promise<void> {
    const context = session.workflowContext;
    if (!context?.runtimeTarget) return;
    await context.workingFilePersistence
      ?.persistSentReasoningEffort?.(context.runtimeTarget, level)
      .catch((error) =>
        Log.warn(
          "[CliExecutionRunner] Failed to persist sent reasoning effort:",
          error
        )
      );
  }

  /**
   * Route the effort a harness's own log reports (Codex's rollout
   * `configuration_update`, the only source for interactive and `codex exec`
   * runs) to the same persistence as the app-server's `thread/start` reply.
   * Returns the unbind function.
   */
  private bindEffectiveReasoningEffort(
    session: CliExecutionSession,
    report: (level: string) => void = (level) =>
      this.persistEffectiveReasoningEffort(session, level)
  ): () => void {
    const parser = this.deps.provider.logParser;
    parser?.setEffectiveReasoningEffortListener?.(report);
    return () => parser?.setEffectiveReasoningEffortListener?.(undefined);
  }

  /**
   * A stdout-sourced headless run whose stdout names no effort (Claude's does
   * not) is read once from the harness's session log instead. Best effort:
   * nothing here may fail the step.
   */
  private async readEffectiveReasoningEffortFromSessionLog(
    session: CliExecutionSession,
    report: (level: string) => void
  ): Promise<void> {
    const parser = this.deps.provider.logParser;
    const sessionId = session.effectiveSessionId;
    if (!parser?.readEffectiveReasoningEffort || !sessionId) return;
    try {
      const level = await parser.readEffectiveReasoningEffort(sessionId);
      if (level) report(level);
    } catch (error) {
      Log.warn(
        "[CliExecutionRunner] Failed to read the effective reasoning effort from the session log:",
        error
      );
    }
  }

  /** Record the effort the harness reported it will run at (best effort). */
  private persistEffectiveReasoningEffort(
    session: CliExecutionSession,
    level: string
  ): void {
    const context = session.workflowContext;
    const persistence = context?.workingFilePersistence;
    if (
      !context?.runtimeTarget ||
      !persistence?.persistEffectiveReasoningEffort
    ) {
      return;
    }
    persistence
      .persistEffectiveReasoningEffort(context.runtimeTarget, level)
      .catch((error) =>
        Log.warn(
          `[CliExecutionRunner] Failed to persist effective reasoning effort ${level}:`,
          error
        )
      );
  }

  private async persistResolvedSessionId(
    session: CliExecutionSession,
    sessionId: string | undefined
  ): Promise<void> {
    if (!sessionId) {
      return;
    }

    session.setExtractedSessionId(sessionId);
    if (this.persistedSessionIds.get(session) === sessionId) {
      return;
    }

    const context = session.workflowContext;
    const persistence = context?.workingFilePersistence;
    if (context?.runtimeTarget && persistence?.persistSessionId) {
      try {
        await persistence.persistSessionId(context.runtimeTarget, sessionId);
        Log.debug(
          `[CliExecutionRunner] Persisted live session ID: ${sessionId}`
        );
      } catch (error) {
        Log.warn(
          `[CliExecutionRunner] Failed to persist live session ID ${sessionId}:`,
          error
        );
        return;
      }
    }
    this.persistedSessionIds.set(session, sessionId);
  }

  private async clearPersistedSessionId(
    session: CliExecutionSession
  ): Promise<void> {
    const context = session.workflowContext;
    const persistence = context?.workingFilePersistence;
    if (context?.runtimeTarget && persistence?.persistSessionId) {
      try {
        await persistence.persistSessionId(context.runtimeTarget, "");
      } catch (error) {
        Log.warn(
          "[CliExecutionRunner] Failed to clear rejected live session ID:",
          error
        );
      }
    }
  }
}
