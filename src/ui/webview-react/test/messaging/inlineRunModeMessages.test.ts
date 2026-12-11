/**
 * Run-mode inline frames through the real inbound router (phase 3 design note
 * §2.1–§2.2): the host publishes the frame stack, then the child run's own
 * view under the INLINE address. The client keeps its frames, shows the
 * child's steps and history, and leaves the base's revisions alone.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@utils/logger", () => ({
  WebviewLog: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import { resetInlineProjectionHandlersForTests } from "@messaging/inlineProjectionMessageHandlers";
import { useWorkflowStore } from "@store/workflowStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useEditorStore } from "@store/editorStore";
import { shownRunAddressOfView } from "@utils/inlineAddressNavigation";
import { FINAL_STEP_PHASES, MESSAGE_TYPES } from "@/types/messages";
import {
  EXECUTION_STATES,
  INLINE_FRAME_MODES,
  RUN_END_REASON_KINDS,
  RUN_WARNING_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  RunRef,
  WorkflowKey,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type {
  InlineProjectionViewFrame,
  InlineProjectionViewMessage,
} from "@root/types/WebviewMessageTypes";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const BASE = {
  workflowKey: "parent",
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-1",
} as unknown as WorkflowLineageViewAddress;

const LEVEL_1: InlineAddress = {
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
  base: BASE,
  inlinePath: ["step-1"],
  levels: [{ attempt: 1 }],
};

function runFrame(): InlineProjectionViewFrame {
  return {
    depth: 1,
    address: LEVEL_1,
    committed: true,
    label: "Verify",
    summary: "Inline workflow",
    mode: INLINE_FRAME_MODES.RUN,
    selection: { attempt: 1 },
    attempts: [1],
  };
}

function dispatch(type: string, payload: Record<string, unknown> = {}) {
  window.dispatchEvent(
    new MessageEvent("message", { data: { type, ...payload } })
  );
}

function publishView(view: Omit<InlineProjectionViewMessage, "type">): void {
  act(() => dispatch(MESSAGE_TYPES.INLINE_PROJECTION_VIEW, view as never));
}

function openRunMode(): void {
  publishView({
    frames: [runFrame()],
    base: BASE,
    baseLabel: "Release — Run 7",
    address: LEVEL_1,
    definition: { steps: [{ prompt: "projected" }] },
    definitionRevision: 4,
    descriptorRevision: 2,
  });
}

/** The child run's own view, as `loadShownRunViewForClient` sends it. */
function childRunViewLoaded(
  steps: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {}
): void {
  act(() =>
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
      address: LEVEL_1,
      workingFile: {
        steps,
        // The child's own revision, unrelated to the base's.
        definitionRevision: 1,
        _runtime: { executionState: EXECUTION_STATES.COMPLETED },
      },
      history: null,
      runSummaries: [],
      workflowProperties: {},
      descriptorRevision: 2,
      workflowName: "Release",
      ...extra,
    })
  );
}

const prompts = () =>
  useWorkflowStore.getState().steps.map((step: any) => step.prompt);

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    displayedViewAddress: BASE,
    appliedViewAddress: BASE,
    appliedDefinitionRevision: 3,
    displayedDefinitionRevision: 3,
    pendingRunViewRequestId: null,
  });
  useEditorStore.getState().resetEditor();
  resetInlineProjectionHandlersForTests();
  renderHook(() => useInboundMessageRouter());
});

describe("a run-mode inline frame", () => {
  it("keeps its frames when the child run's view arrives and shows the child's steps", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran one" }, { prompt: "ran two" }]);

    const ui = useUiStore.getState();
    expect(ui.inlineFrames).toHaveLength(1);
    expect(ui.inlineBaseLabel).toBe("Release — Run 7");
    expect(ui.displayedViewAddress).toEqual(LEVEL_1);
    expect(ui.appliedViewAddress).toEqual(LEVEL_1);
    expect(ui.isViewingHistory).toBe(true);
    expect(prompts()).toEqual(["ran one", "ran two"]);
    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.COMPLETED
    );
  });

  it("leaves the base's revisions to the next mutation, not the child's own", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran" }]);

    const ui = useUiStore.getState();
    expect(ui.displayedDefinitionRevision).toBe(4);
    expect(ui.appliedDefinitionRevision).toBe(4);
  });

  it("does not drop a child snapshot whose revision is below the base's", () => {
    openRunMode();
    // Revision 1 against an applied 4 would read as regressive for a RUN view.
    childRunViewLoaded([{ prompt: "ran" }]);
    expect(prompts()).toEqual(["ran"]);
  });

  it("keeps the child's steps when the host re-publishes the same frame", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran" }]);

    publishView({
      frames: [runFrame()],
      base: BASE,
      baseLabel: "Release — Run 7",
      address: LEVEL_1,
      definition: { steps: [{ prompt: "projected" }] },
      definitionRevision: 5,
    });

    expect(prompts()).toEqual(["ran"]);
    expect(useUiStore.getState().displayedDefinitionRevision).toBe(5);
  });

  it("delivers the bound child's pushes, which a definition frame would ignore", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran" }]);

    act(() =>
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        state: EXECUTION_STATES.RUNNING,
      })
    );
    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.RUNNING
    );
  });

  it("ignores the parent's pushes while a definition-mode frame is open", () => {
    publishView({
      frames: [{ ...runFrame(), mode: INLINE_FRAME_MODES.DEFINITION }],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "projected" }] },
      definitionRevision: 4,
    });
    act(() =>
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        state: EXECUTION_STATES.RUNNING,
      })
    );
    expect(useWorkflowStore.getState().executionState).not.toBe(
      EXECUTION_STATES.RUNNING
    );
    expect(useUiStore.getState().isViewingHistory).toBe(false);
  });

  it("ignores a late child snapshot once the client went Back to the base", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran" }]);
    // Back: the host closed the stack and re-sent the base's own view.
    act(() =>
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: BASE,
        workingFile: { steps: [{ prompt: "base" }], definitionRevision: 9 },
        runSummaries: [],
        workflowProperties: {},
        descriptorRevision: 2,
      })
    );
    expect(prompts()).toEqual(["base"]);

    // A republish built before Back arrives afterwards.
    childRunViewLoaded([{ prompt: "late child" }]);

    expect(prompts()).toEqual(["base"]);
    expect(useUiStore.getState().displayedViewAddress).toEqual(BASE);
    expect(useUiStore.getState().inlineFrames).toEqual([]);
  });

  it("ignores a child snapshot for a level that is not the top frame", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran" }]);
    const otherLevel = { ...LEVEL_1, levels: [{ attempt: 2 }] };
    childRunViewLoaded([{ prompt: "other attempt" }], { address: otherLevel });
    expect(prompts()).toEqual(["ran"]);
  });

  it("ignores a child snapshot while a definition-mode frame is on top", () => {
    publishView({
      frames: [{ ...runFrame(), mode: INLINE_FRAME_MODES.DEFINITION }],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "projected" }] },
      definitionRevision: 4,
    });
    childRunViewLoaded([{ prompt: "stale child" }]);
    expect(prompts()).toEqual(["projected"]);
  });

  it("keeps the child's summary and live flag from its snapshot, and clears them with the next view", () => {
    openRunMode();
    const summary = { runRef: "run-1", runId: 1 };
    childRunViewLoaded([{ prompt: "ran" }], {
      shownRunSummary: summary,
      liveState: {
        executionState: EXECUTION_STATES.RUNNING,
        currentIndex: 0,
        steps: [{ prompt: "ran" }],
      },
    });
    expect(useUiStore.getState().shownRunSummary).toEqual(summary);
    expect(useUiStore.getState().shownRunBoundLive).toBe(true);

    childRunViewLoaded([{ prompt: "ran" }], { shownRunSummary: summary });
    expect(useUiStore.getState().shownRunBoundLive).toBe(false);
  });

  describe("SHOWN_RUN_SUMMARY_UPDATED", () => {
    const settled = { runRef: "run-1", runId: 1, executionState: "completed" };

    function shownRun() {
      const ui = useUiStore.getState();
      return shownRunAddressOfView(ui.displayedViewAddress, ui.inlineFrames);
    }

    function showRunningChild() {
      openRunMode();
      childRunViewLoaded([{ prompt: "ran" }], {
        shownRunSummary: {
          runRef: "run-1",
          runId: 1,
          executionState: "running",
        },
        liveState: {
          executionState: EXECUTION_STATES.RUNNING,
          currentIndex: 0,
          steps: [{ prompt: "ran" }],
        },
      });
    }

    it("replaces the load-time summary of the child on screen", () => {
      showRunningChild();
      const run = shownRun();
      expect(run).toBeDefined();
      act(() =>
        dispatch(MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED, {
          run,
          summary: settled,
        })
      );
      expect(useUiStore.getState().shownRunSummary).toEqual(settled);
    });

    it("drops a push for a run the client no longer shows", () => {
      showRunningChild();
      const run = shownRun();
      act(() =>
        dispatch(MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED, {
          run: { ...run, runRef: "run-other" },
          summary: settled,
        })
      );
      expect(useUiStore.getState().shownRunSummary).toMatchObject({
        executionState: "running",
      });
    });

    it("matches the applied run while navigation to another run is in flight", () => {
      showRunningChild();
      const run = shownRun();
      act(() => {
        useUiStore.setState({
          displayedViewAddress: {
            workflowKey: "parent",
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: "run-next",
          } as never,
        });
      });
      act(() =>
        dispatch(MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED, {
          run,
          summary: settled,
        })
      );
      expect(useUiStore.getState().shownRunSummary).toEqual(settled);
    });

    it("updates top-level runSummaries endReason and runWarnings in place without reloading the view", () => {
      const topLevelSummary = {
        workflowKey: "parent",
        runRef: "run-1",
        runDirectory: "/runs/parent/run-1",
        runId: 1,
        startedAt: 1000,
        executionState: EXECUTION_STATES.RUNNING,
        definitionRevision: 1,
        stepCount: 1,
        hasMixedHarnesses: false,
        hasMixedModels: false,
        importedFrom: { kind: "runBundle", sourcePath: "/tmp/bundle.zip" },
      };
      act(() =>
        dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
          address: BASE,
          workingFile: {
            steps: [{ prompt: "base" }],
            definitionRevision: 4,
            _runtime: { executionState: EXECUTION_STATES.RUNNING },
          },
          runSummaries: [topLevelSummary],
          executionRunRef: "run-1",
          workflowProperties: {},
          descriptorRevision: 2,
        })
      );
      expect(useUiStore.getState().runWarnings).toEqual([]);
      expect(useUiStore.getState().runSummaries[0].endReason).toBeUndefined();

      const warning = {
        kind: RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED,
        step: "final:1",
        message:
          "The final step pass 1 called append_step, but ctrlyoke refused it.",
      };
      // Live warnings-only push while the run is still running.
      act(() =>
        dispatch(MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED, {
          run: { workflowKey: "parent", runRef: "run-1" },
          runWarnings: [warning],
        })
      );
      expect(useUiStore.getState().runWarnings).toEqual([warning]);
      expect(useUiStore.getState().runSummaries[0].executionState).toBe(
        EXECUTION_STATES.RUNNING
      );

      // Settlement push with endReason and warnings.
      const endReason = {
        kind: RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED,
        step: "0",
        resumable: true,
        resumeAt: "2026-12-10T19:17:00.000Z",
        nextCommand: "ctrlyoke continue --workflow parent --run run-1",
      };
      act(() =>
        dispatch(MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED, {
          run: { workflowKey: "parent", runRef: "run-1" },
          summary: {
            ...topLevelSummary,
            importedFrom: undefined,
            executionState: EXECUTION_STATES.ERROR,
            endReason,
          },
          runWarnings: [warning],
        })
      );
      const updated = useUiStore.getState().runSummaries[0];
      expect(updated.executionState).toBe(EXECUTION_STATES.ERROR);
      expect(updated.endReason).toEqual(endReason);
      expect(updated.importedFrom).toEqual(topLevelSummary.importedFrom);
      expect(useUiStore.getState().runWarnings).toEqual([warning]);

      // Continuing the failed run in place clears the stale endReason immediately.
      act(() => {
        useUiStore.getState().markExecutionRunFinished(EXECUTION_STATES.ERROR);
        useUiStore.getState().markExecutionRunStarted();
      });
      expect(useUiStore.getState().runSummaries[0].executionState).toBe(
        EXECUTION_STATES.RUNNING
      );
      expect(useUiStore.getState().runSummaries[0].endReason).toBeUndefined();
    });

    it("drops a top-level summary push for a run the client is not viewing", () => {
      act(() =>
        dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
          address: BASE,
          workingFile: { steps: [{ prompt: "base" }], definitionRevision: 4 },
          runSummaries: [
            {
              workflowKey: "parent",
              runRef: "run-1",
              runId: 1,
              executionState: EXECUTION_STATES.COMPLETED,
            },
          ],
          workflowProperties: {},
          descriptorRevision: 2,
        })
      );
      act(() =>
        dispatch(MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED, {
          run: { workflowKey: "parent", runRef: "run-2" },
          runWarnings: [
            {
              kind: RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED,
              step: "final:1",
              message: "Refused on another run.",
            },
          ],
        })
      );
      expect(useUiStore.getState().runWarnings).toEqual([]);
    });

    it("preserves pushed endReason and runWarnings across a failed run-view load rollback", () => {
      const runningSummary = {
        workflowKey: "parent" as WorkflowKey,
        runRef: "run-1" as RunRef,
        runDirectory: "/runs/parent/run-1",
        runId: 1,
        startedAt: 1000,
        executionState: EXECUTION_STATES.RUNNING,
        definitionRevision: 1,
        stepCount: 1,
        hasMixedHarnesses: false,
        hasMixedModels: false,
      };
      act(() =>
        dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
          address: BASE,
          workingFile: {
            steps: [{ prompt: "base" }],
            definitionRevision: 4,
            _runtime: { executionState: EXECUTION_STATES.RUNNING },
          },
          runSummaries: [runningSummary],
          executionRunRef: "run-1",
          workflowProperties: {},
          descriptorRevision: 2,
        })
      );

      // Start a pending navigation away from BASE (cross-lineage) that will fail.
      act(() => {
        useUiStore.getState().requestRunViewLoad(
          {
            workflowKey: "other" as WorkflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: "run-9" as RunRef,
          },
          [],
          undefined,
          "Other workflow"
        );
      });

      const warning = {
        kind: RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED,
        step: "final:1",
        message:
          "The final step pass 1 called append_step, but ctrlyoke refused it.",
      };
      const endReason = {
        kind: RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED,
        step: "0",
        resumable: true,
        nextCommand: "ctrlyoke continue --workflow parent --run run-1",
      };
      // Live push arrives for the still-applied run while the navigation is pending.
      act(() =>
        dispatch(MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED, {
          run: { workflowKey: "parent", runRef: "run-1" },
          summary: {
            ...runningSummary,
            executionState: EXECUTION_STATES.ERROR,
            endReason,
          },
          runWarnings: [warning],
        })
      );

      // The pending navigation fails and rolls back to BASE: pushed values must survive.
      act(() => {
        useUiStore.getState().rollbackRunViewLoad();
      });
      const afterCrossRollback = useUiStore.getState();
      expect(afterCrossRollback.runSummaries[0].executionState).toBe(
        EXECUTION_STATES.ERROR
      );
      expect(afterCrossRollback.runSummaries[0].endReason).toEqual(endReason);
      expect(afterCrossRollback.runWarnings).toEqual([warning]);

      // Also verify a failed same-run reload rollback preserves a newer push.
      act(() => {
        useUiStore.getState().markViewAddressApplied(BASE, 4);
        useUiStore
          .getState()
          .requestRunViewLoad(BASE, afterCrossRollback.runSummaries, undefined);
      });
      act(() =>
        dispatch(MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED, {
          run: { workflowKey: "parent", runRef: "run-1" },
          runWarnings: [],
        })
      );
      act(() => {
        useUiStore.getState().rollbackRunViewLoad();
      });
      expect(useUiStore.getState().runWarnings).toEqual([]);
      expect(useUiStore.getState().runSummaries[0].endReason).toEqual(
        endReason
      );
    });

    it("preserves pushed inline child shownRunSummary and runWarnings across a failed rollback", () => {
      showRunningChild();
      const run = shownRun();
      expect(run).toBeDefined();
      const currentAddress = useUiStore.getState().displayedViewAddress!;
      act(() => {
        useUiStore.getState().requestRunViewLoad(currentAddress, [], undefined);
      });
      const warning = {
        kind: RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED,
        step: "final:1",
        message: "Child refusal.",
      };
      act(() =>
        dispatch(MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED, {
          run,
          summary: settled,
          runWarnings: [warning],
        })
      );
      act(() => {
        useUiStore.getState().rollbackRunViewLoad();
      });
      expect(useUiStore.getState().shownRunSummary).toEqual(settled);
      expect(useUiStore.getState().runWarnings).toEqual([warning]);
    });
  });

  it("a RUN address snapshot still leaves the projection", () => {
    openRunMode();
    act(() =>
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: BASE,
        workingFile: { steps: [{ prompt: "base" }], definitionRevision: 9 },
        runSummaries: [],
        workflowProperties: {},
        descriptorRevision: 2,
      })
    );
    expect(useUiStore.getState().inlineFrames).toEqual([]);
    expect(prompts()).toEqual(["base"]);
  });
});

describe("SELECT_PROMPT_FOR_EDIT from the host", () => {
  const selected = () => useEditorStore.getState().selectionTarget;

  it("selects the step at that index once the new run's view has loaded", () => {
    act(() =>
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: BASE,
        workingFile: {
          steps: [
            { prompt: "first" },
            { type: "workflow", workflow: "child.ctrlyoke.yaml" },
          ],
          definitionRevision: 5,
        },
        runSummaries: [],
        workflowProperties: {},
        descriptorRevision: 2,
      })
    );
    act(() =>
      dispatch(MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT, {
        index: 1,
        viewAddress: BASE,
      })
    );

    expect(selected()).toMatchObject({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 1,
    });
  });

  it("is dropped when the view it names never loaded", () => {
    const other = { ...BASE, runRef: "run-new" } as never;
    // The client is still on the old view: the new run's RUN_VIEW_LOADED was dropped.
    act(() =>
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: BASE,
        workingFile: {
          steps: [{ prompt: "first" }, { prompt: "second" }],
          definitionRevision: 5,
        },
        runSummaries: [],
        workflowProperties: {},
        descriptorRevision: 2,
      })
    );
    const before = selected();
    act(() =>
      dispatch(MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT, {
        index: 1,
        viewAddress: other,
      })
    );
    expect(selected()).toEqual(before);
  });

  it("is dropped without a view address", () => {
    act(() =>
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: BASE,
        workingFile: {
          steps: [{ prompt: "a" }, { prompt: "b" }],
          definitionRevision: 5,
        },
        runSummaries: [],
        workflowProperties: {},
        descriptorRevision: 2,
      })
    );
    const before = selected();
    act(() => dispatch(MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT, { index: 1 }));
    expect(selected()).toEqual(before);
  });

  it("ignores an index the loaded steps do not have", () => {
    const before = selected();
    act(() =>
      dispatch(MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT, {
        index: 7,
        viewAddress: BASE,
      })
    );
    expect(selected()).toEqual(before);
  });
});

describe("Save in a run-mode inline frame", () => {
  function saveDialogData(address: WorkflowViewAddress): void {
    act(() =>
      dispatch(MESSAGE_TYPES.SAVE_WORKFLOW_DIALOG_DATA, {
        requestId: "save-1",
        address,
        title: "Save Verify",
        subtitle: "A copy of this sub-workflow run's workflow",
        defaultPath: "/workspace/verify.ctrlyoke.yaml",
        defaultFormat: "yaml",
      })
    );
  }

  it("opens the dialog for a copy of the sub-workflow shown", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran" }]);

    saveDialogData(LEVEL_1);

    const ui = useUiStore.getState();
    expect(ui.saveWorkflowDialogOpen).toBe(true);
    expect(ui.saveWorkflowDialogData?.address).toEqual(LEVEL_1);
  });

  it("ignores a dialog for the parent once a sub-workflow is shown", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran" }]);

    saveDialogData(BASE);

    expect(useUiStore.getState().saveWorkflowDialogOpen).toBe(false);
  });
});
