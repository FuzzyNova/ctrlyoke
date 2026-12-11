import type { StatusOptions } from "./StatusCommandDefinitions";
import { bootstrapCliWorkspace } from "./CliWorkspaceBootstrap";
import type { CliWorkspaceBootstrap } from "./CliWorkspaceBootstrap";
import {
  GlobalWorkflowStatusService,
  formatTestRunLabel,
  type GlobalWorkflowStatusRow,
  type GlobalWorkflowChildStatusRow,
  type GlobalWorkflowStatusWording,
  type GlobalWorkflowRunningStepRow,
} from "../core/orchestration/GlobalWorkflowStatusService";
import { resolveCliWorkflowKey } from "./CliRunSelector";
import type { RunRef, WorkflowKey } from "../types/CtrlYokeTypes";
import {
  CLI_STATUS_LIVENESS_REASONS,
  CLI_STATUS_LIVENESS_STATES,
  WORKFLOW_LOCK_LIVENESS,
  type CliStatusLivenessReason,
  type CliStatusLivenessState,
} from "../types/DashboardConstants";
import {
  isActiveLock,
  readWorkflowLockInspection,
} from "../utils/WorkflowLockInspector";
import type { WorkflowLockInspection } from "../utils/WorkflowLockInspector";
import type { RunProgress } from "../core/orchestration/RunProgressRollup";
import { globalStatusProgressLabel } from "../utils/ctrlyokeToolViews/globalStatusModel";
import {
  isProcessAlive,
  type ProcessLivenessCheck,
} from "../utils/LockSafetyPrimitives";

export interface CliStatusCommandIo {
  writeOut(message: string): void;
  writeErr?(message: string): void;
}

export interface CliStatusCommandDependencies {
  bootstrapCliWorkspace?: typeof bootstrapCliWorkspace;
  readWorkflowLockInspection?: typeof readWorkflowLockInspection;
  isProcessAlive?: ProcessLivenessCheck;
  now?: () => number;
}

/** CLI wording for the shared status service's errors. */
const CLI_STATUS_WORDING: GlobalWorkflowStatusWording = {
  surface: "status",
  runRequiresWorkflow: "--run requires --workflow",
  listWorkflowsHint:
    "Run `ctrlyoke history list` to see the workflow keys that exist.",
  testRunLabel: formatTestRunLabel,
};

export interface CliStatusLiveness {
  state: CliStatusLivenessState;
  reason: CliStatusLivenessReason;
  /** Age of the lock's heartbeat; null when runner.json has none. */
  heartbeatAgeMs: number | null;
  /** The lock's process whenever runner.json exists, even when stale. */
  pid: number | null;
  lastHeartbeat: number | null;
  /** The run runner.json is held for, when it is a different run. */
  lockRunRef?: string;
}

export interface CliStatusWorkflow extends GlobalWorkflowStatusRow {
  liveness: CliStatusLiveness;
}

export async function statusCommand(
  options: StatusOptions,
  io: CliStatusCommandIo,
  dependencies: CliStatusCommandDependencies = {}
): Promise<void> {
  const workspace: CliWorkspaceBootstrap = await (
    dependencies.bootstrapCliWorkspace ?? bootstrapCliWorkspace
  )(options);
  const workflowKey = options.workflow
    ? await resolveCliWorkflowKey(
        workspace.workspaceRoot,
        workspace.createLineageRepository(),
        options.workflow,
        io.writeErr ?? ((message) => console.error(message))
      )
    : undefined;
  const now = (dependencies.now ?? Date.now)();
  const processAlive = dependencies.isProcessAlive ?? isProcessAlive;
  const inspectLock =
    dependencies.readWorkflowLockInspection ?? readWorkflowLockInspection;
  const inspections = new Map<WorkflowKey, Promise<WorkflowLockInspection>>();
  const inspectOnce: typeof readWorkflowLockInspection = (root, key) => {
    let inspection = inspections.get(key);
    if (!inspection) {
      inspection = inspectLock(root, key, {
        now: () => now,
        isProcessAlive: processAlive,
      });
      inspections.set(key, inspection);
    }
    return inspection;
  };
  const result = await new GlobalWorkflowStatusService(
    workspace.workspaceRoot,
    workspace.createLineageRepository(),
    CLI_STATUS_WORDING,
    inspectOnce,
    { includeProgress: true, now: () => now }
  ).getStatus({
    ...(workflowKey && { workflowKey }),
    ...(options.run && { runRef: options.run as RunRef }),
  });
  const workflows: CliStatusWorkflow[] = await Promise.all(
    result.workflows.map(async (row) => {
      const inspection = await inspectOnce(
        workspace.workspaceRoot,
        row.workflowKey
      );
      return {
        ...row,
        liveness: describeLiveness(inspection, row.runRef, now, processAlive),
      };
    })
  );
  const response = { ...result, workflows };
  if (options.json) {
    io.writeOut(JSON.stringify(response));
    return;
  }
  const lines: string[] = [];
  if (workflows.length === 0) {
    lines.push("No workflows are executing.");
  } else {
    lines.push(formatStatusTable(workflows));
    for (const workflow of workflows) {
      if (workflow.pauseReason)
        lines.push(`${workflow.workflowKey}: ${workflow.pauseReason.message}`);
    }
    lines.push(formatStepsHint(workflows));
  }
  if (result.omittedCount > 0) {
    lines.push(
      `${result.omittedCount} more executing workflow${result.omittedCount === 1 ? "" : "s"} not shown.`
    );
  }
  if (result.note) lines.push(result.note);
  io.writeOut(lines.join("\n"));
}

function describeLiveness(
  inspection: WorkflowLockInspection,
  runRef: string | null,
  now: number,
  processAlive: ProcessLivenessCheck
): CliStatusLiveness {
  if (inspection.liveness === WORKFLOW_LOCK_LIVENESS.ABSENT) {
    return {
      state: CLI_STATUS_LIVENESS_STATES.STALE,
      reason: CLI_STATUS_LIVENESS_REASONS.ABSENT,
      heartbeatAgeMs: null,
      pid: null,
      lastHeartbeat: null,
    };
  }
  const { lock } = inspection;
  // A lock written by a newer ctrlyoke is reported active without being
  // validated, so its fields are guarded rather than trusted.
  const lastHeartbeat =
    typeof lock.lastHeartbeat === "number" &&
    Number.isFinite(lock.lastHeartbeat)
      ? lock.lastHeartbeat
      : null;
  const pid =
    typeof lock.pid === "number" && Number.isSafeInteger(lock.pid)
      ? lock.pid
      : null;
  const evidence = {
    heartbeatAgeMs:
      lastHeartbeat === null ? null : Math.max(0, now - lastHeartbeat),
    pid,
    lastHeartbeat,
  };
  if (isActiveLock(inspection)) {
    if (lock.runRef === runRef) {
      return {
        state: CLI_STATUS_LIVENESS_STATES.ALIVE,
        reason: CLI_STATUS_LIVENESS_REASONS.ACTIVE,
        ...evidence,
      };
    }
    return {
      state: CLI_STATUS_LIVENESS_STATES.STALE,
      reason: CLI_STATUS_LIVENESS_REASONS.OTHER_RUN,
      ...evidence,
      lockRunRef: lock.runRef,
    };
  }
  return {
    state: CLI_STATUS_LIVENESS_STATES.STALE,
    reason:
      pid === null || !processAlive(pid)
        ? CLI_STATUS_LIVENESS_REASONS.STALE_DEAD_PID
        : CLI_STATUS_LIVENESS_REASONS.STALE_HEARTBEAT,
    ...evidence,
  };
}

function formatStatusTable(workflows: readonly CliStatusWorkflow[]): string {
  const columns = [
    "WORKFLOW",
    "RUN",
    "STATE",
    "STEP",
    "HARNESS",
    "MODEL",
    "STARTED",
    "PID",
    "HEARTBEAT",
    "LIVENESS",
  ];
  const rows = workflows.map((workflow) => [
    workflow.workflowKey,
    workflow.runRef ?? "—",
    workflow.executionState,
    globalStatusProgressLabel(workflow),
    workflow.harness ?? "—",
    workflow.model ?? "—",
    workflow.startedAt === null
      ? "—"
      : new Date(workflow.startedAt).toISOString(),
    workflow.liveness.pid === null ? "—" : String(workflow.liveness.pid),
    workflow.liveness.heartbeatAgeMs === null
      ? "—"
      : formatAge(workflow.liveness.heartbeatAgeMs),
    workflow.liveness.reason === CLI_STATUS_LIVENESS_REASONS.ACTIVE
      ? workflow.liveness.state
      : `${workflow.liveness.state} (${workflow.liveness.reason})`,
  ]);
  const widths = columns.map((column, index) =>
    Math.max(column.length, ...rows.map((row) => row[index].length))
  );
  const render = (row: string[]) =>
    row
      .map((cell, index) => cell.padEnd(widths[index]))
      .join("  ")
      .trimEnd();
  const renderChildren = (
    children: readonly GlobalWorkflowChildStatusRow[],
    depth: number
  ): string[] =>
    children.flatMap((child) => [
      `${"  ".repeat(depth)}${child.stepName} (${child.child})  ${child.executionState}  ${child.currentStep ?? "—"}/${child.totalSteps}${child.pauseReason ? `  ${child.pauseReason.message}` : ""}${child.progress ? `  ${formatProgress(child.progress)}` : ""}`,
      ...renderChildren(child.children ?? [], depth + 1),
    ]);
  return [
    render(columns),
    ...rows.flatMap((row, index) => [
      render(row),
      ...(workflows[index].runningSteps ?? []).map(
        (step) => `  ${formatRunningStep(step)}`
      ),
      ...renderChildren(workflows[index].children ?? [], 1),
    ]),
  ].join("\n");
}

/** One running step: where it is, then its progress. */
function formatRunningStep(step: GlobalWorkflowRunningStepRow): string {
  const where =
    step.step === null
      ? `final pass ${step.finalStepPass}`
      : `step ${step.step}`;
  return `${where}${step.name ? ` ${step.name}` : ""}  ${formatProgress(step)}`;
}

/** `harness/model  elapsed  tokens  last output`, with "—" for what is unknown. */
function formatProgress(progress: RunProgress): string {
  const parts = [
    `${progress.harness ?? "—"}/${progress.model ?? "—"}`,
    progress.elapsedSeconds === null
      ? "—"
      : formatAge(progress.elapsedSeconds * 1000),
    progress.tokens === undefined
      ? "— tokens"
      : `${formatTokenCount(progress.tokens)} tokens`,
    progress.lastOutputAgoSeconds === undefined
      ? "no output seen"
      : `last output ${formatAge(progress.lastOutputAgoSeconds * 1000)} ago`,
  ];
  return parts.join("  ");
}

function formatTokenCount(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

/**
 * Points at `history steps`, which shows any workflow's steps (running or
 * not) but is hard to find from `status`. With one row the command is ready to
 * paste; with several it names the placeholders.
 */
export function formatStepsHint(
  workflows: readonly Pick<CliStatusWorkflow, "workflowKey" | "runRef">[]
): string {
  const only = workflows.length === 1 ? workflows[0] : undefined;
  const workflow = only?.workflowKey ?? "<workflow>";
  const run = only ? (only.runRef ?? undefined) : "<run>";
  return `\nPer-step view: ctrlyoke history steps --workflow ${workflow}${run ? ` --run ${run}` : ""}`;
}

function formatAge(milliseconds: number): string {
  if (milliseconds < 60_000) return `${Math.floor(milliseconds / 1000)}s`;
  if (milliseconds < 3_600_000) return `${Math.floor(milliseconds / 60_000)}m`;
  return `${Math.floor(milliseconds / 3_600_000)}h`;
}
