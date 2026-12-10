import chalk from "chalk";
import type { RunAddress } from "../types/SubWorkflowTypes";
import {
  isChildRunAddress,
  type ChildRunAddress,
} from "../types/SubWorkflowTypes";
import type { WorkflowStep } from "../types/CtrlYokeTypes";
import type { ParallelGroupTopology } from "../core/ParallelGroupTopology";
import {
  buildContinuationPreview,
  CONTINUE_STEP_REASONS,
  type ContinuePreview,
  type ContinuePreviewCommand,
  type ContinuePreviewRun,
  type ContinuePreviewStep,
  type ContinuationPreviewDependencies,
} from "../core/orchestration/ContinuationPreview";
import { WorkflowLineageRepository } from "../core/orchestration/WorkflowLineageRepository";
import { OutputHistoryManager } from "../core/orchestration/OutputHistoryManager";
import { ChildRunStore } from "../core/orchestration/ChildRunStore";
import { readStoredHarnessQuota } from "../core/harness/shared/usage/HarnessUsageService";
import {
  assertChildRunContinuable,
  directContinuationOf,
} from "../core/orchestration/ChildRunDirectAction";
import { secretRedactionService } from "../utils/SecretRedactionService";
import { CLI_USAGE_EXIT_CODE } from "./CliExitCode";
import {
  resolveCliChildRun,
  resolveCliRunRefAtLineage,
  resolveCliWorkflowKey,
} from "./CliRunSelector";

/**
 * `ctrlyoke continue --dry-run` and `ctrlyoke append --dry-run`: resolve the
 * run the same way the real commands do, build the read-only preview
 * (`ContinuationPreview`) and print it. Exit `0` when nothing blocks the real
 * command and `2` (the code a refused continuation reports) when something does.
 */

export interface ContinueDryRunRequest {
  command: ContinuePreviewCommand;
  workspaceRoot: string;
  /** `--workflow` value. */
  workflow: string;
  /** `--run` value. */
  run: string;
  /** `--child` selector, when given. */
  child?: string;
  json: boolean;
  defaultHarness: string;
  observer: ContinuationPreviewDependencies["observer"];
  /** `append`: parse the tail the real command would append to `address`. */
  loadAppendedSteps?: (
    address: RunAddress
  ) => Promise<readonly WorkflowStep[] | ParallelGroupTopology>;
  writeLine?: (line: string) => void;
  /** Test seams. */
  dependencies?: Partial<
    Pick<
      ContinuationPreviewDependencies,
      "worktreeManager" | "readQuota" | "now"
    >
  >;
}

/** Returns the process exit code. Throws on an unresolvable target (usage error). */
export async function runContinueDryRun(
  request: ContinueDryRunRequest
): Promise<number> {
  const lineageRepository = new WorkflowLineageRepository();
  const workflowKey = await resolveCliWorkflowKey(
    request.workspaceRoot,
    lineageRepository,
    request.workflow
  );
  const runRef = await resolveCliRunRefAtLineage(
    request.workspaceRoot,
    new OutputHistoryManager(request.workspaceRoot),
    workflowKey,
    request.run,
    "--run"
  );
  const resolved = await resolveCliChildRun(
    request.workspaceRoot,
    { workflowKey, runRef },
    request.child
  );
  const address = isChildRunAddress(resolved)
    ? directContinuationOf(resolved)
    : resolved;
  if (isChildRunAddress(address)) {
    assertChildRunContinuable(
      await ChildRunStore.readJoined(
        request.workspaceRoot,
        address as ChildRunAddress
      )
    );
  }
  const appendedTail = request.loadAppendedSteps
    ? await request.loadAppendedSteps(address)
    : undefined;
  const appendedSteps = appendedTail
    ? isParallelGroupTopology(appendedTail)
      ? appendedTail.steps
      : appendedTail
    : undefined;
  const appendedParallelGroups =
    appendedTail && isParallelGroupTopology(appendedTail)
      ? appendedTail.parallelGroups
      : undefined;
  const preview = await buildContinuationPreview({
    workspaceRoot: request.workspaceRoot,
    command: request.command,
    address,
    appendedSteps,
    appendedParallelGroups,
    observer: request.observer,
    defaultHarness: request.defaultHarness,
    lineageRepository,
    readQuota: (harness) => readStoredHarnessQuota(harness as never),
    ...request.dependencies,
  });

  const write = request.writeLine ?? ((line: string) => console.log(line));
  if (request.json) {
    write(JSON.stringify(secretRedactionService.redactValue(preview)));
  } else {
    renderContinuePreview(preview, (line) =>
      write(secretRedactionService.redactText(line))
    );
  }
  return preview.ok ? 0 : CLI_USAGE_EXIT_CODE;
}

/** The text layout, following `run --dry-run`: a bold title, a dim summary, bold sections. */
export function renderContinuePreview(
  preview: ContinuePreview,
  writeLine: (line: string) => void
): void {
  const run = preview.run;
  writeLine(
    chalk.bold(
      `Dry run: ${preview.command} ${preview.workflowKey}/${preview.runRef}${run.child ? ` (child ${run.child})` : ""}`
    )
  );
  const appendedCount = preview.appended?.length ?? 0;
  writeLine(
    chalk.dim(
      `State ${run.executionState} · ${run.steps.length} step(s) will run${
        run.finalStep ? " plus the final step" : ""
      } · ${run.settledStepCount} already settled${
        appendedCount > 0 ? ` · ${appendedCount} appended` : ""
      }. Nothing was changed.`
    )
  );
  writeLine("");

  writeLine(chalk.bold("Steps"));
  renderRun(run, "  ", writeLine);
  if (preview.appended?.length) {
    writeLine("");
    writeLine(chalk.bold("Appended steps"));
    for (const step of preview.appended) writeLine(formatStep(step, "  "));
  }

  if (preview.problems.length > 0) {
    writeLine("");
    writeLine(chalk.bold("Preflight"));
    for (const problem of preview.problems) {
      writeLine(
        problem.blocking
          ? chalk.red(`✗ ${problem.message}`)
          : chalk.yellow(`⚠ ${problem.message}`)
      );
    }
  }
  writeLine("");
  writeLine(
    preview.ok
      ? chalk.green("✓ Nothing blocks this command.")
      : chalk.red("✗ This command would fail at once; see Preflight.")
  );
}

function renderRun(
  run: ContinuePreviewRun,
  indent: string,
  writeLine: (line: string) => void
): void {
  if (run.steps.length === 0 && !run.finalStep) {
    writeLine(chalk.dim(`${indent}(nothing left to run)`));
  }
  for (const step of run.steps) {
    writeLine(formatStep(step, indent));
    if (step.child) {
      writeLine(
        chalk.dim(
          `${indent}  child run ${step.child.child ?? ""} (${step.child.executionState})`
        )
      );
      renderRun(step.child, `${indent}    `, writeLine);
    }
  }
  if (run.finalStep) {
    const harness = run.finalStep.harness
      ? chalk.dim(` ${run.finalStep.harness}`)
      : "";
    writeLine(
      `${indent}final step  ${reasonText(run.finalStep.reason)}${harness}`
    );
  }
  if (run.worktree) {
    const worktree = run.worktree;
    const where = worktree.worktreePath ? ` ${worktree.worktreePath}` : "";
    const branch = worktree.branchName ? ` (${worktree.branchName})` : "";
    const dirty =
      worktree.hasUncommittedChanges === true
        ? chalk.yellow(" · has uncommitted changes")
        : worktree.hasUncommittedChanges === false
          ? chalk.dim(" · clean")
          : "";
    const branchNote =
      worktree.branchPresent === false
        ? chalk.dim(" · branch missing, cut from the recorded base")
        : "";
    writeLine(
      `${indent}worktree: ${worktree.disposition}${where}${branch}${dirty}${branchNote}`
    );
  }
}

function isParallelGroupTopology(
  value: readonly WorkflowStep[] | ParallelGroupTopology
): value is ParallelGroupTopology {
  return !Array.isArray(value);
}

function reasonText(reason: string): string {
  return reason === CONTINUE_STEP_REASONS.FAILED ? "failed, retried" : reason;
}

function formatStep(step: ContinuePreviewStep, indent: string): string {
  const group = step.parallelGroup
    ? chalk.dim(
        ` [parallel ${step.parallelGroup.startIndex}–${step.parallelGroup.endIndex}]`
      )
    : "";
  const harness = step.harness ? chalk.dim(` ${step.harness}`) : "";
  const label = step.label ? ` ${step.label}` : "";
  return `${indent}${String(step.index).padStart(3)}  ${reasonText(step.reason).padEnd(11)} ${step.kind}${label}${harness}${group}`;
}
