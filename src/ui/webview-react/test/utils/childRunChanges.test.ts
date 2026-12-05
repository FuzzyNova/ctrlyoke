import { describe, expect, it } from "vitest";
import {
  buildChildRunChangeData,
  isImportedRootRun,
} from "@utils/childRunChanges";
import {
  childRunChangesKey,
  isChildRunChangesKeyUnder,
  rootRunOfViewAddress,
} from "@utils/childRunChangesKey";
import {
  CLI_EVENT_TYPES,
  FILE_OPERATION_KINDS,
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { WorkflowOutputHistory } from "@root/types/OutputHistoryTypes";

function cliEntry(
  target: { kind: string; stepIndex?: number; loopIndex?: number },
  events: unknown[],
  sequence: number
) {
  return {
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target,
    runIndex: 0,
    attemptIndex: 0,
    cliOutput: {
      structured: { events, metadata: {} },
      elapsed: 1,
      isStreaming: false,
      timestampMs: 1000 + sequence,
    },
    timestampMs: 1000 + sequence,
    sequence,
  };
}

const writeEvent = (path: string) => ({
  type: CLI_EVENT_TYPES.FILE_WRITE,
  data: { path, content: "created", success: true },
});

const snapshotOf = (paths: string[]) => ({
  capturedAt: 1,
  strategy: "filesystem" as const,
  changedFiles: paths.map((path) => ({
    path,
    changeType: FILE_OPERATION_KINDS.CREATED,
  })),
});

function history(
  overrides: Partial<WorkflowOutputHistory> = {}
): WorkflowOutputHistory {
  return {
    orderedEntries: [],
    promptOutputs: {},
    executionState: "completed",
    ...overrides,
  } as unknown as WorkflowOutputHistory;
}

describe("buildChildRunChangeData", () => {
  it("lists a step entry per changed step, labelled by position, and counts its files", () => {
    const data = buildChildRunChangeData(
      history({
        orderedEntries: [
          cliEntry(
            { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            [writeEvent("src/a.ts")],
            1
          ),
          cliEntry(
            { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
            [writeEvent("src/b.ts"), writeEvent("src/c.ts")],
            2
          ),
        ] as never,
        promptOutputs: {
          0: { workspaceSnapshot: snapshotOf(["src/a.ts"]) },
          1: { workspaceSnapshot: snapshotOf(["src/b.ts", "src/c.ts"]) },
        } as never,
      })
    );

    expect(data.entries.map((entry) => entry.label)).toEqual([
      "Step 1",
      "Step 2",
    ]);
    expect(data.entries.map((entry) => entry.target)).toEqual([
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
    ]);
    expect(data.summary.total).toBe(3);
  });

  it("labels a finalStep pass and targets its loop index", () => {
    const data = buildChildRunChangeData(
      history({
        orderedEntries: [
          cliEntry(
            { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
            [writeEvent("src/final.ts")],
            1
          ),
        ] as never,
        finalStepOutputs: {
          1: { workspaceSnapshot: snapshotOf(["src/final.ts"]) },
        } as never,
      })
    );
    expect(data.entries).toHaveLength(1);
    expect(data.entries[0].target).toEqual({
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 1,
    });
    expect(data.entries[0].label).toMatch(/2/);
  });

  it("is empty for a history without file changes", () => {
    const data = buildChildRunChangeData(
      history({
        orderedEntries: [
          cliEntry(
            { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            [{ type: CLI_EVENT_TYPES.TEXT, data: { text: "hello" } }],
            1
          ),
        ] as never,
      })
    );
    expect(data.entries).toEqual([]);
    expect(data.summary.total).toBe(0);
  });
});

describe("child change keys", () => {
  const run = (runRef: string, attempt = 1) => ({
    workflowKey: "wf" as never,
    runRef: runRef as never,
    child: [{ segment: "abcdef012345", attempt }] as const,
  });

  it("differ by attempt and name their root", () => {
    expect(childRunChangesKey(run("r1", 1))).not.toBe(
      childRunChangesKey(run("r1", 2))
    );
    expect(
      isChildRunChangesKeyUnder(childRunChangesKey(run("r1")), {
        workflowKey: "wf" as never,
        runRef: "r1" as never,
      })
    ).toBe(true);
    expect(
      isChildRunChangesKeyUnder(childRunChangesKey(run("r2")), {
        workflowKey: "wf" as never,
        runRef: "r1" as never,
      })
    ).toBe(false);
    expect(
      isChildRunChangesKeyUnder("not json", {
        workflowKey: "wf" as never,
        runRef: "r1" as never,
      })
    ).toBe(false);
  });

  it("root a view address by its run base, and a draft by nothing", () => {
    const base = {
      workflowKey: "wf",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "r1",
    } as never;
    expect(rootRunOfViewAddress(base)).toEqual({
      workflowKey: "wf",
      runRef: "r1",
    });
    expect(
      rootRunOfViewAddress({
        workflowKey: "wf",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        base,
        inlinePath: ["p1"],
      } as never)
    ).toEqual({ workflowKey: "wf", runRef: "r1" });
    expect(
      rootRunOfViewAddress({
        workflowKey: "wf",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      } as never)
    ).toBeUndefined();
  });
});

describe("isImportedRootRun", () => {
  const summaries = [
    {
      workflowKey: "wf" as never,
      runRef: "r1",
      importedFrom: { workflowName: "Original" },
    },
    { workflowKey: "wf" as never, runRef: "r2" },
  ] as never;
  it("reads the root run's import provenance from the lineage summaries", () => {
    expect(
      isImportedRootRun(summaries, {
        workflowKey: "wf" as never,
        runRef: "r1" as never,
      })
    ).toBe(true);
    expect(
      isImportedRootRun(summaries, {
        workflowKey: "wf" as never,
        runRef: "r2" as never,
      })
    ).toBe(false);
    expect(
      isImportedRootRun(summaries, {
        workflowKey: "other" as never,
        runRef: "r1" as never,
      })
    ).toBe(false);
    expect(
      isImportedRootRun(summaries, {
        workflowKey: "wf" as never,
        runRef: "r3" as never,
      })
    ).toBe(false);
  });
});
