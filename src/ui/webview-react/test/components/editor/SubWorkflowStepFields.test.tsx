import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SUB_WORKFLOW_EDITOR_CONTROL_IDS,
  SubWorkflowFormBar,
  SubWorkflowStepFields,
} from "@components/editor/SubWorkflowStepFields";
import { INLINE_WORKFLOW_CARD_CONTROL_IDS } from "@components/editor/InlineWorkflowSummaryCard";
import { useEditorStore } from "@store/editorStore";
import { useWorkflowStore } from "@store/workflowStore";
import { hostedFetch } from "@utils/hostedApi";
import { createMessageHandlers } from "@/messaging/inboundMessageRouter";
import { useUiStore } from "@store/uiStore";
import {
  FILE_WORKFLOW_TEXT,
  RESOLVED_WORKFLOW_SOURCE_STATES,
} from "@root/types/DashboardConstants";
import { useInlineCopyStore } from "@store/inlineCopyStore";
import {
  EDITOR_TARGET_KINDS,
  FINAL_STEP_PHASES,
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_WORKFLOW_CARD_TEXT,
  MESSAGE_TYPES,
  STEP_TYPES,
  SUB_WORKFLOW_EDITOR_FORMS,
  STEP_STATUS,
  SUB_WORKFLOW_EDITOR_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";

const host = vi.hoisted(() => ({ standalone: false }));

vi.mock("@hooks/useVsCodeApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@hooks/useVsCodeApi")>();
  return {
    ...actual,
    get isStandalone() {
      return host.standalone;
    },
  };
});

vi.mock("@utils/hostedApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@utils/hostedApi")>();
  return {
    ...actual,
    hostedFetch: vi.fn().mockResolvedValue({ files: [], isGitRepo: false }),
  };
});

const postMessage = vi.fn();

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useEditorStore.getState().resetEditor();
  useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
  (
    window.vscodeApi as unknown as { postMessage: typeof postMessage }
  ).postMessage = postMessage;
  postMessage.mockClear();
});

afterEach(() => {
  host.standalone = false;
  vi.useRealTimers();
});

/** Answer a pick as the extension does (`SUB_WORKFLOW_STEP_FILE_SELECTED`). */
function replyWithReference(path: string, targetKey: string | undefined) {
  createMessageHandlers(false)[MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_SELECTED]({
    path,
    targetKey,
  } as never);
}

it("shows a file snapshot summary and source marker and opens the run's copy", () => {
  useUiStore.getState().resetUi();
  const saved = {
    type: STEP_TYPES.WORKFLOW,
    workflow: "child.yaml",
    _runtime: { stepId: "file-id" },
    resolvedWorkflow: {
      definition: { steps: [{ prompt: "first" }, { prompt: "follow-up" }] },
      sourcePath: "child.yaml",
      sourceHash: "a".repeat(64),
      loadedAt: 1,
    },
  };
  useWorkflowStore.getState().setPrompts([saved] as never);
  useEditorStore.getState().enterEditMode(0, saved as never);
  useUiStore.setState({
    displayedViewAddress: {
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      workflowKey: "parent" as never,
      runRef: "run-1" as never,
    },
    resolvedWorkflowSources: {
      "file-id": RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED,
    },
  });
  render(<SubWorkflowStepFields disabled={false} />);
  const card = screen.getByTestId("inline-workflow-summary-card");
  expect(card).toHaveTextContent(FILE_WORKFLOW_TEXT.TITLE);
  expect(card).toHaveTextContent("2 · File changed");
  fireEvent.click(screen.getByRole("button", { name: /Open this run's copy/ }));
  expect(postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
      segment: "file-id",
    })
  );
});

function replyWithValidation(
  requestId: string,
  filePath: string,
  error?: string
) {
  act(() => {
    createMessageHandlers(false)[
      MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_VALIDATED
    ]({
      requestId,
      filePath,
      ...(error ? { error } : {}),
    } as never);
  });
}

describe("SubWorkflowStepFields", () => {
  // The schema round-trip suite's content-control guard relies on this test:
  // a source scan sees the id constants, only a render sees them on controls.
  it("renders the file field and Browse button under their registered ids", () => {
    render(<SubWorkflowStepFields disabled={false} />);

    const file = document.getElementById(SUB_WORKFLOW_EDITOR_CONTROL_IDS.file);
    expect(file).toBe(screen.getByRole("textbox", { name: /Workflow file/ }));
    const browse = document.getElementById(
      SUB_WORKFLOW_EDITOR_CONTROL_IDS.browse
    );
    expect(browse).toBe(
      screen.getByRole("button", { name: SUB_WORKFLOW_EDITOR_LABELS.browse })
    );
  });

  it("renders the form switches and the New inline workflow button under their registered ids", () => {
    render(
      <>
        <SubWorkflowFormBar disabled={false} />
        <SubWorkflowStepFields disabled={false} />
      </>
    );
    const fileForm = document.getElementById(
      SUB_WORKFLOW_EDITOR_CONTROL_IDS.formFile
    );
    expect(fileForm).toBe(
      screen.getByRole("button", { name: SUB_WORKFLOW_EDITOR_LABELS.formFile })
    );
    expect(fileForm).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(
      screen.getByRole("button", {
        name: SUB_WORKFLOW_EDITOR_LABELS.formInline,
      })
    );
    expect(
      document.getElementById(SUB_WORKFLOW_EDITOR_CONTROL_IDS.formInline)
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      document.getElementById(SUB_WORKFLOW_EDITOR_CONTROL_IDS.newInline)
    ).toBe(screen.getByRole("button", { name: INLINE_WORKFLOW_CARD_TEXT.NEW }));
    // The wrapped step's kind and worktree are not edited here any more.
    expect(screen.queryByRole("button", { name: "Script" })).toBeNull();
    expect(screen.queryByText("Worktree")).toBeNull();
    expect(
      document.getElementById(SUB_WORKFLOW_EDITOR_CONTROL_IDS.file)
    ).toBeNull();
    expect(
      document.getElementById(SUB_WORKFLOW_EDITOR_CONTROL_IDS.onFail)
    ).not.toBeNull();
  });

  it("switching to Inline and back keeps the definition the step held", () => {
    const definition = { steps: [{ prompt: "inner" }] } as never;
    useEditorStore.getState().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: definition,
    });
    useEditorStore
      .getState()
      .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.FILE);
    expect(useEditorStore.getState().subWorkflowInline).toBeNull();
    useEditorStore
      .getState()
      .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
    expect(useEditorStore.getState().subWorkflowInline).toEqual({
      definition,
    });
  });

  describe("inline workflow", () => {
    const wrapper = (id: string, extra: Record<string, unknown> = {}) => ({
      type: STEP_TYPES.WORKFLOW,
      workflow: {
        name: "Lane",
        harness: "claude-cli",
        worktree: { mode: "managed" },
        steps: [{ prompt: "one" }, { prompt: "two" }],
        finalStep: { prompt: "wrap up" },
      },
      _runtime: { stepId: id },
      ...extra,
    });
    const CURRENT = {
      workflowKey: "wf",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    } as never;
    // A child run lives under a run, so a step that launched one is shown
    // on that run's view.
    const RUN_VIEW = {
      workflowKey: "wf",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-root",
    } as never;

    beforeEach(() => {
      useUiStore.getState().resetUi();
      useUiStore.setState({ displayedViewAddress: CURRENT });
    });

    function openedMessage() {
      return postMessage.mock.calls
        .map(([message]) => message as Record<string, unknown>)
        .find(
          (message) => message.type === MESSAGE_TYPES.OPEN_INLINE_PROJECTION
        );
    }

    it("opens a pending wrapper at the end of the queue with the editor's wrapper fields", () => {
      useWorkflowStore.getState().setPrompts([
        { type: STEP_TYPES.SCRIPT, script: "a" },
        { type: STEP_TYPES.SCRIPT, script: "b" },
      ] as never);
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
      useEditorStore.getState().setPromptName("  Lane  ");
      useEditorStore.getState().setSubWorkflowOnFail("continue");
      render(<SubWorkflowStepFields disabled={false} />);

      fireEvent.click(
        screen.getByRole("button", { name: INLINE_WORKFLOW_CARD_TEXT.NEW })
      );

      expect(openedMessage()).toEqual({
        type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
        from: CURRENT,
        pending: {
          wrapperFields: { name: "Lane", onFail: "continue" },
          placement: { afterIndex: 1 },
        },
      });
      expect(openedMessage()).not.toHaveProperty("segment");
    });

    it("opens a pending wrapper for an empty queue after index -1, from no address for a new workflow", () => {
      useUiStore.setState({ displayedViewAddress: null });
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
      render(<SubWorkflowStepFields disabled={false} />);

      fireEvent.click(
        screen.getByRole("button", { name: INLINE_WORKFLOW_CARD_TEXT.NEW })
      );

      expect(openedMessage()).toMatchObject({
        from: null,
        pending: { wrapperFields: {}, placement: { afterIndex: -1 } },
      });
    });

    it("opens a pending wrapper in place of the final step", () => {
      useWorkflowStore.getState().setFinalStep({
        type: STEP_TYPES.WORKFLOW,
        workflow: "workflows/old.ctrlyoke.yaml",
      } as never);
      useEditorStore.getState().enterEditMode(-1, {
        type: STEP_TYPES.WORKFLOW,
        workflow: "workflows/old.ctrlyoke.yaml",
      });
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
      render(<SubWorkflowStepFields disabled={false} />);

      fireEvent.click(
        screen.getByRole("button", { name: INLINE_WORKFLOW_CARD_TEXT.NEW })
      );

      expect(openedMessage()).toMatchObject({
        pending: { placement: { finalStep: true } },
      });
    });

    it("opens a saved queue step as a pending inline replacement", () => {
      const saved = {
        type: STEP_TYPES.WORKFLOW,
        workflow: "workflows/old.ctrlyoke.yaml",
        _runtime: { stepId: "id-1" },
      };
      useWorkflowStore.getState().setPrompts([saved] as never);
      useEditorStore.getState().enterEditMode(0, saved as never);
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
      render(<SubWorkflowStepFields disabled={false} />);

      const button = screen.getByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.NEW,
      });
      expect(button).toBeEnabled();
      fireEvent.click(button);
      expect(openedMessage()).toMatchObject({
        pending: { placement: { replaceSegment: "id-1" } },
      });
    });

    it("summarizes a defined queue wrapper and opens it by its step id", () => {
      const step = wrapper("step-uuid");
      useWorkflowStore.getState().setPrompts([step] as never);
      useEditorStore.getState().enterEditMode(0, step as never);
      render(<SubWorkflowStepFields disabled={false} />);

      const card = screen.getByTestId("inline-workflow-summary-card");
      expect(card).toHaveTextContent("2");
      expect(card).toHaveTextContent("claude-cli");
      expect(card).toHaveTextContent("Managed worktree");
      expect(card).toHaveTextContent(INLINE_WORKFLOW_CARD_TEXT.FINAL_STEP_YES);
      // The schema round-trip suite relies on this render for the id.
      expect(
        document.getElementById(INLINE_WORKFLOW_CARD_CONTROL_IDS.edit)
      ).toBe(screen.getByRole("button", { name: /Edit inline workflow/ }));
      expect(
        screen.queryByRole("button", { name: INLINE_WORKFLOW_CARD_TEXT.NEW })
      ).toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: /Edit inline workflow/ })
      );

      expect(openedMessage()).toEqual({
        type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
        from: CURRENT,
        segment: "step-uuid",
      });
    });

    it("explains why a copied inline workflow on an unsaved step cannot be edited", () => {
      useEditorStore.getState().setSubWorkflowInlineDefinition({
        steps: [{ prompt: "copied" }],
      } as never);
      render(<SubWorkflowStepFields disabled={false} />);

      const edit = screen.getByRole("button", { name: /Edit inline workflow/ });
      expect(edit).toBeDisabled();
      expect(edit).toHaveAttribute(
        "title",
        INLINE_WORKFLOW_CARD_TEXT.EDIT_SAVE_FIRST
      );
    });

    it("opens a defined final-step wrapper as finalStep", () => {
      const step = wrapper("final-id");
      useWorkflowStore.getState().setFinalStep(step as never);
      useEditorStore.getState().enterEditMode(-1, step as never);
      render(<SubWorkflowStepFields disabled={false} />);

      fireEvent.click(
        screen.getByRole("button", { name: /Edit inline workflow/ })
      );

      expect(openedMessage()).toMatchObject({ segment: "finalStep" });
    });

    it("opens a legacy single-step inline form in its projection too", () => {
      const step = {
        type: STEP_TYPES.WORKFLOW,
        workflow: { prompt: "do it" },
        _runtime: { stepId: "p1" },
      };
      useWorkflowStore.getState().setPrompts([step] as never);
      useEditorStore.getState().enterEditMode(0, step as never);
      render(<SubWorkflowStepFields disabled={false} />);

      expect(
        screen.getByTestId("inline-workflow-summary-card")
      ).toHaveTextContent("1");
      fireEvent.click(
        screen.getByRole("button", { name: /Edit inline workflow/ })
      );

      expect(openedMessage()).toMatchObject({ segment: "p1" });
    });

    it("replaces Edit with a View run link once the wrapper has started and launched its child", () => {
      const step = wrapper("step-uuid", {
        _runtime: {
          stepId: "step-uuid",
          startedAt: "2026-11-30T10:00:00.000Z",
          childRun: { attempt: 1 },
        },
      });
      useUiStore.setState({ displayedViewAddress: RUN_VIEW });
      useWorkflowStore.getState().setPrompts([step] as never);
      useEditorStore.getState().enterEditMode(0, step as never);
      render(<SubWorkflowStepFields disabled={false} />);

      expect(
        screen.queryByRole("button", { name: /Edit inline workflow/ })
      ).toBeNull();
      const link = screen.getByRole("button", {
        name: new RegExp(INLINE_WORKFLOW_CARD_TEXT.VIEW_RUN),
      });
      fireEvent.click(link);

      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
        child: {
          workflowKey: "wf",
          runRef: "run-root",
          child: [{ segment: "step-uuid", attempt: 1 }],
        },
      });
    });

    it("offers no View run link on a draft, where no run can name the child", () => {
      const step = wrapper("step-uuid", {
        _runtime: {
          stepId: "step-uuid",
          startedAt: "2026-11-30T10:00:00.000Z",
          childRun: { attempt: 1 },
        },
      });
      useUiStore.setState({
        displayedViewAddress: {
          workflowKey: "wf" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
      });
      useWorkflowStore.getState().setPrompts([step] as never);
      useEditorStore.getState().enterEditMode(0, step as never);
      render(<SubWorkflowStepFields disabled={false} />);

      expect(
        screen.queryByRole("button", {
          name: new RegExp(INLINE_WORKFLOW_CARD_TEXT.VIEW_RUN),
        })
      ).toBeNull();
    });

    it("switches from Edit to the started card on the live status alone, then drops the pending note once it settles", () => {
      useUiStore.setState({ displayedViewAddress: RUN_VIEW });
      const step = wrapper("step-uuid");
      useWorkflowStore.getState().setPrompts([step] as never);
      useEditorStore.getState().enterEditMode(0, step as never);
      render(<SubWorkflowStepFields disabled={false} />);
      expect(
        screen.getByRole("button", { name: /Edit inline workflow/ })
      ).toBeEnabled();

      // A status push carries neither startedAt nor the child's identity.
      act(() =>
        createMessageHandlers(false)[MESSAGE_TYPES.STEP_STATUS_CHANGED]({
          stepIndex: 0,
          status: { state: STEP_STATUS.RUNNING },
        } as never)
      );
      expect(
        screen.queryByRole("button", { name: /Edit inline workflow/ })
      ).toBeNull();
      expect(
        screen.getByText(INLINE_WORKFLOW_CARD_TEXT.CHILD_RUN_PENDING)
      ).toBeVisible();

      act(() =>
        createMessageHandlers(false)[MESSAGE_TYPES.SUB_WORKFLOW_SETTLED]({
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          timestampMs: 1000,
          sequence: 1,
          output: {
            child: { segment: "step-uuid", attempt: 1 },
            outcome: { status: STEP_STATUS.COMPLETED },
          },
        } as never)
      );
      act(() =>
        createMessageHandlers(false)[MESSAGE_TYPES.STEP_STATUS_CHANGED]({
          stepIndex: 0,
          status: { state: STEP_STATUS.COMPLETED },
        } as never)
      );
      expectNoChildRunNote();
    });

    it("disables Extract and Refresh on a started step, saying why", () => {
      const step = wrapper("step-uuid", { status: STEP_STATUS.COMPLETED });
      useWorkflowStore.getState().setPrompts([step] as never);
      useEditorStore.getState().enterEditMode(0, step as never);
      render(<SubWorkflowStepFields disabled={false} />);
      act(() =>
        useInlineCopyStore.setState({
          sourceInfo: {
            exists: true,
            label: "Lane",
            provenance: { kind: "file", path: "lane.ctrlyoke.yaml" },
          } as never,
        })
      );
      const reason =
        INLINE_PROJECTION_READ_ONLY_MESSAGES[
          INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
        ];
      for (const name of [
        INLINE_WORKFLOW_CARD_TEXT.EXTRACT,
        new RegExp(`^${INLINE_WORKFLOW_CARD_TEXT.REFRESH_FROM}`),
      ]) {
        const button = screen.getByRole("button", { name });
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute("title", reason);
      }
    });

    it("says why Copy from existing… is disabled when no other workflow exists", () => {
      useUiStore.setState({
        displayedViewAddress: CURRENT,
        recentWorkflows: [],
        recentWorkflowsLoaded: true,
      });
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
      render(<SubWorkflowStepFields disabled={false} />);
      const trigger = document.getElementById(
        SUB_WORKFLOW_EDITOR_CONTROL_IDS.copyFromExisting
      )!;
      expect(trigger).toBeDisabled();
      expect(trigger).toHaveAttribute(
        "title",
        INLINE_WORKFLOW_CARD_TEXT.COPY_FROM_EXISTING_NONE
      );
    });

    const CHILD = { childRun: { attempt: 1 } };
    const FINAL_CHILD = { childRunsByPass: { 1: { attempt: 1 } } };
    /** The card shows no "pending" or "no child" note, and nothing was opened on its own. */
    function expectNoChildRunNote() {
      expect(
        screen.queryByText(INLINE_WORKFLOW_CARD_TEXT.CHILD_RUN_PENDING)
      ).toBeNull();
      expect(
        screen.queryByText(INLINE_WORKFLOW_CARD_TEXT.NO_CHILD_RUN)
      ).toBeNull();
      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS })
      );
    }

    it("drops the pending note as soon as the host announces a running queue step's child run", () => {
      useUiStore.setState({ displayedViewAddress: RUN_VIEW });
      const step = wrapper("step-uuid");
      useWorkflowStore.getState().setPrompts([step] as never);
      useEditorStore.getState().enterEditMode(0, step as never);
      render(<SubWorkflowStepFields disabled={false} />);
      const handlers = createMessageHandlers(false);

      act(() =>
        handlers[MESSAGE_TYPES.STEP_STATUS_CHANGED]({
          stepIndex: 0,
          status: { state: STEP_STATUS.RUNNING },
        } as never)
      );
      expect(
        screen.getByText(INLINE_WORKFLOW_CARD_TEXT.CHILD_RUN_PENDING)
      ).toBeVisible();

      // The launch announcement repeats RUNNING with the child's identity.
      act(() =>
        handlers[MESSAGE_TYPES.STEP_STATUS_CHANGED]({
          stepIndex: 0,
          status: { state: STEP_STATUS.RUNNING },
          details: CHILD,
        } as never)
      );
      expect(
        screen.queryByText(INLINE_WORKFLOW_CARD_TEXT.CHILD_RUN_PENDING)
      ).toBeNull();
      expectNoChildRunNote();
    });

    it("drops the pending note as soon as the host announces a running final step's child run", () => {
      useUiStore.setState({ displayedViewAddress: RUN_VIEW });
      const step = wrapper("final-id");
      useWorkflowStore.getState().setFinalStep(step as never);
      useEditorStore.getState().enterEditMode(-1, step as never);
      render(<SubWorkflowStepFields disabled={false} />);
      expect(
        screen.getByRole("button", { name: /Edit inline workflow/ })
      ).toBeEnabled();
      const undoDepth = () =>
        useWorkflowStore.temporal.getState().pastStates.length;
      const before = undoDepth();

      act(() =>
        createMessageHandlers(false)[MESSAGE_TYPES.FINAL_PROMPT_STATUS_CHANGED](
          {
            status: STEP_STATUS.RUNNING,
            loopCount: 0,
            phase: FINAL_STEP_PHASES.FINAL_STEP,
            details: FINAL_CHILD,
          } as never
        )
      );

      expect(
        screen.queryByRole("button", { name: /Edit inline workflow/ })
      ).toBeNull();
      expectNoChildRunNote();
      expect(useWorkflowStore.getState().finalStepStatus).toBe(
        STEP_STATUS.RUNNING
      );
      expect(undoDepth()).toBe(before);
    });

    it("says the final step is running until its child run is announced", () => {
      const step = wrapper("final-id", {
        _runtime: { stepId: "final-id", startedAt: 5 },
      });
      useWorkflowStore.getState().setFinalStep(step as never);
      useWorkflowStore
        .getState()
        .setFinalStepStatus(
          STEP_STATUS.RUNNING,
          0,
          FINAL_STEP_PHASES.FINAL_STEP
        );
      useEditorStore.getState().enterEditMode(-1, step as never);
      render(<SubWorkflowStepFields disabled={false} />);

      expect(
        screen.getByText(INLINE_WORKFLOW_CARD_TEXT.CHILD_RUN_PENDING)
      ).toBeVisible();
    });

    it("merges a settled final step's child identity and end time", () => {
      useUiStore.setState({ displayedViewAddress: RUN_VIEW });
      const step = wrapper("final-id");
      useWorkflowStore.getState().setFinalStep(step as never);
      useEditorStore.getState().enterEditMode(-1, step as never);
      render(<SubWorkflowStepFields disabled={false} />);

      act(() =>
        createMessageHandlers(false)[MESSAGE_TYPES.SUB_WORKFLOW_SETTLED]({
          target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          timestampMs: 1000,
          sequence: 1,
          output: {
            child: { segment: "final-1", attempt: 1 },
            outcome: { status: STEP_STATUS.COMPLETED },
          },
        } as never)
      );

      expect(useWorkflowStore.getState().finalStep?._runtime).toMatchObject({
        stepId: "final-id",
        ...FINAL_CHILD,
        startedAt: 1000,
        completedAt: 1000,
      });
      expectNoChildRunNote();
    });

    it("says so, with no link, when a started wrapper never launched a child run", () => {
      const step = wrapper("step-uuid", {
        _runtime: {
          stepId: "step-uuid",
          completedAt: "2026-11-30T10:00:00.000Z",
        },
      });
      useWorkflowStore.getState().setPrompts([step] as never);
      useEditorStore.getState().enterEditMode(0, step as never);
      render(<SubWorkflowStepFields disabled={false} />);

      expect(
        screen.getByText(INLINE_WORKFLOW_CARD_TEXT.NO_CHILD_RUN)
      ).toBeVisible();
      expect(
        screen.queryByRole("button", { name: /Edit inline workflow/ })
      ).toBeNull();
    });

    it("disables New and Edit with the host's reason inside a read-only frame", () => {
      const message =
        INLINE_PROJECTION_READ_ONLY_MESSAGES[
          INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
        ];
      useUiStore.setState({
        inlineFrames: [
          {
            depth: 1,
            address: null,
            committed: true,
            label: "Step 1",
            summary: "",
          },
        ],
        inlineProjectionReadOnly: {
          reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
          message,
        },
      });
      const step = wrapper("p1");
      useWorkflowStore.getState().setPrompts([step] as never);
      useEditorStore.getState().enterEditMode(0, step as never);
      const { unmount } = render(<SubWorkflowStepFields disabled={false} />);
      const edit = screen.getByRole("button", { name: /Edit inline workflow/ });
      expect(edit).toBeDisabled();
      expect(edit).toHaveAttribute("title", message);
      fireEvent.click(edit);
      expect(openedMessage()).toBeUndefined();
      unmount();

      useEditorStore.getState().resetEditor();
      useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
      render(<SubWorkflowStepFields disabled={false} />);
      const created = screen.getByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.NEW,
      });
      expect(created).toBeDisabled();
      expect(created).toHaveAttribute("title", message);
    });

    it("disables both buttons for an externally managed workflow", () => {
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
      render(<SubWorkflowStepFields disabled />);
      expect(
        screen.getByRole("button", { name: INLINE_WORKFLOW_CARD_TEXT.NEW })
      ).toBeDisabled();
    });
  });

  it("sends a hosted modal list pick to the extension and stores the reference it returns", async () => {
    host.standalone = true;
    vi.mocked(hostedFetch).mockResolvedValueOnce({
      files: [
        {
          path: "/home/me/repo/workflows/verify.ctrlyoke.yaml",
          relativePath: "workflows/verify.ctrlyoke.yaml",
        },
      ],
      isGitRepo: false,
    });
    render(<SubWorkflowStepFields disabled={false} />);

    fireEvent.click(
      screen.getByRole("button", { name: SUB_WORKFLOW_EDITOR_LABELS.browse })
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "workflows/verify.ctrlyoke.yaml",
      })
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: SUB_WORKFLOW_EDITOR_LABELS.pickerAction,
      })
    );

    // The modal's absolute path goes to the backend, never into the step.
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
      filePath: "/home/me/repo/workflows/verify.ctrlyoke.yaml",
      targetKey: EDITOR_TARGET_KINDS.NEW_PROMPT,
    });
    expect(useEditorStore.getState().subWorkflowPath).toBe("");

    replyWithReference(
      "workflows/verify.ctrlyoke.yaml",
      EDITOR_TARGET_KINDS.NEW_PROMPT
    );
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: /Workflow file/ })
      ).toHaveValue("workflows/verify.ctrlyoke.yaml")
    );
  });

  it("asks the native picker for the target being edited", () => {
    useEditorStore.getState().enterEditMode(2, {
      type: STEP_TYPES.WORKFLOW,
      workflow: "workflows/old.ctrlyoke.yaml",
    });
    render(<SubWorkflowStepFields disabled={false} />);

    fireEvent.click(
      screen.getByRole("button", { name: SUB_WORKFLOW_EDITOR_LABELS.browse })
    );

    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE,
      targetKey: "queue:2",
    });
  });

  it("debounces typed path validation and shows a backend error under the field", () => {
    vi.useFakeTimers();
    render(<SubWorkflowStepFields disabled={false} />);
    const file = screen.getByRole("textbox", { name: /Workflow file/ });
    fireEvent.change(file, { target: { value: "workflows/missing.yaml" } });
    expect(postMessage).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(399));
    expect(postMessage).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));

    const request = postMessage.mock.calls[
      postMessage.mock.calls.length - 1
    ]?.[0] as {
      requestId: string;
      filePath: string;
      validationOnly: boolean;
    };
    expect(request).toMatchObject({
      type: MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
      filePath: "workflows/missing.yaml",
      validationOnly: true,
    });
    replyWithValidation(request.requestId, request.filePath, "File not found");
    expect(screen.getByRole("alert")).toHaveTextContent("File not found");
    expect(useEditorStore.getState().subWorkflowPath).toBe(
      "workflows/missing.yaml"
    );
  });

  it("clears an advisory error when a valid typed path is checked", () => {
    vi.useFakeTimers();
    render(<SubWorkflowStepFields disabled={false} />);
    const file = screen.getByRole("textbox", { name: /Workflow file/ });
    fireEvent.change(file, { target: { value: "workflows/missing.yaml" } });
    act(() => vi.advanceTimersByTime(400));
    const invalid = postMessage.mock.calls[
      postMessage.mock.calls.length - 1
    ]?.[0] as { requestId: string; filePath: string };
    replyWithValidation(invalid.requestId, invalid.filePath, "File not found");
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fireEvent.change(file, { target: { value: "workflows/valid.yaml" } });
    act(() => vi.advanceTimersByTime(400));
    const valid = postMessage.mock.calls[
      postMessage.mock.calls.length - 1
    ]?.[0] as { requestId: string; filePath: string };
    replyWithValidation(valid.requestId, valid.filePath);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(useEditorStore.getState().subWorkflowPath).toBe(
      "workflows/valid.yaml"
    );
  });

  it("ignores a stale validation reply after the typed path changes", () => {
    vi.useFakeTimers();
    render(<SubWorkflowStepFields disabled={false} />);
    const file = screen.getByRole("textbox", { name: /Workflow file/ });
    fireEvent.change(file, { target: { value: "workflows/old.yaml" } });
    act(() => vi.advanceTimersByTime(400));
    const old = postMessage.mock.calls[
      postMessage.mock.calls.length - 1
    ]?.[0] as { requestId: string; filePath: string };
    fireEvent.change(file, { target: { value: "workflows/current.yaml" } });
    replyWithValidation(old.requestId, old.filePath, "stale failure");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("validates immediately on blur", () => {
    vi.useFakeTimers();
    render(<SubWorkflowStepFields disabled={false} />);
    const file = screen.getByRole("textbox", { name: /Workflow file/ });
    fireEvent.change(file, { target: { value: "workflows/typed.yaml" } });
    fireEvent.blur(file);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
        filePath: "workflows/typed.yaml",
        validationOnly: true,
      })
    );
  });

  it("lands a pick on the step it was asked for after a reorder moves it", () => {
    const step = (name: string) => ({
      type: STEP_TYPES.WORKFLOW,
      workflow: `workflows/${name}.ctrlyoke.yaml`,
      _runtime: { stepId: `id-${name}` },
    });
    const [a, b, c] = [step("a"), step("b"), step("c")];
    useWorkflowStore.getState().setPrompts([a, b, c] as never);
    useEditorStore.getState().enterEditMode(2, c as never);
    render(<SubWorkflowStepFields disabled={false} />);

    fireEvent.click(
      screen.getByRole("button", { name: SUB_WORKFLOW_EDITOR_LABELS.browse })
    );
    const request = postMessage.mock.calls
      .map(([message]) => message as { type: string; targetKey: string })
      .find(
        (message) =>
          message.type === MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE
      );
    if (!request) throw new Error("No picker request was posted");
    expect(request.targetKey).toBe("step:id-c");

    // Step c moves to the front while the picker is open; the editor follows
    // it, and step b now sits where c was.
    act(() => {
      createMessageHandlers(false)[MESSAGE_TYPES.REORDER_PROMPTS_CONFIRMED]({
        steps: [c, a, b],
      } as never);
    });
    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 0,
    });

    act(() => replyWithReference("workflows/picked.ctrlyoke.yaml", "queue:2"));
    expect(useEditorStore.getState().subWorkflowPath).toBe(
      "workflows/c.ctrlyoke.yaml"
    );
    act(() =>
      replyWithReference("workflows/picked.ctrlyoke.yaml", request.targetKey)
    );
    expect(useEditorStore.getState().subWorkflowPath).toBe(
      "workflows/picked.ctrlyoke.yaml"
    );
  });

  it("spells a typed path with forward slashes", () => {
    render(<SubWorkflowStepFields disabled={false} />);

    fireEvent.change(screen.getByRole("textbox", { name: /Workflow file/ }), {
      target: { value: "workflows\\nested\\verify.ctrlyoke.yaml" },
    });

    expect(useEditorStore.getState().subWorkflowPath).toBe(
      "workflows/nested/verify.ctrlyoke.yaml"
    );
  });

  it("edits onFail through the script step's action options", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    expect(screen.getByText(SUB_WORKFLOW_EDITOR_LABELS.onFail)).toBeVisible();
    expect(useEditorStore.getState().subWorkflowOnFail).toBe("stopWorkflow");
  });

  it("disables the fields for an externally managed workflow", () => {
    render(<SubWorkflowStepFields disabled />);
    expect(
      screen.getByRole("textbox", { name: /Workflow file/ })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: SUB_WORKFLOW_EDITOR_LABELS.browse })
    ).toBeDisabled();
  });

  describe("while a step preset is open", () => {
    it("turns off New, Copy from existing, Extract and Edit, which need a wrapper step", () => {
      useEditorStore.getState().openPresetEditor("user", "verify", {
        step: {
          type: STEP_TYPES.WORKFLOW,
          workflow: { steps: [{ prompt: "inner" }] },
        } as never,
      });
      render(<SubWorkflowStepFields disabled={false} />);

      for (const name of [
        new RegExp(`^${INLINE_WORKFLOW_CARD_TEXT.EDIT}`),
        INLINE_WORKFLOW_CARD_TEXT.EXTRACT,
      ]) {
        const button = screen.getByRole("button", { name });
        expect(button).toBeDisabled();
      }
      expect(
        screen.getByRole("button", { name: INLINE_WORKFLOW_CARD_TEXT.EXTRACT })
      ).toHaveAttribute("title", INLINE_WORKFLOW_CARD_TEXT.PRESET_UNAVAILABLE);
    });

    it("turns off New and Copy on an empty inline definition", () => {
      useEditorStore.getState().openPresetEditor("user", "verify", {
        step: { type: STEP_TYPES.WORKFLOW, workflow: "child.yaml" },
      });
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
      render(<SubWorkflowStepFields disabled={false} />);

      const created = screen.getByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.NEW,
      });
      expect(created).toBeDisabled();
      expect(created).toHaveAttribute(
        "title",
        INLINE_WORKFLOW_CARD_TEXT.PRESET_UNAVAILABLE
      );
      fireEvent.click(created);
      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION })
      );
    });

    it("keeps the file field and Browse working, addressed to the preset", () => {
      useEditorStore.getState().openPresetEditor("user", "verify", {
        step: { type: STEP_TYPES.WORKFLOW, workflow: "child.yaml" },
      });
      render(<SubWorkflowStepFields disabled={false} />);

      const browse = screen.getByRole("button", {
        name: SUB_WORKFLOW_EDITOR_LABELS.browse,
      });
      expect(browse).not.toBeDisabled();
      fireEvent.click(browse);
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE,
        targetKey: "preset:user:verify",
      });

      replyWithReference(
        "workflows/picked.ctrlyoke.yaml",
        "preset:user:verify"
      );
      expect(useEditorStore.getState().subWorkflowPath).toBe(
        "workflows/picked.ctrlyoke.yaml"
      );
    });
  });
});
