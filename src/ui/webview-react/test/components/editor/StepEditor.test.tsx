/**
 * Tests for StepEditor's EXECUTE_PROMPT submission addressing.
 *
 * A prompt-editor submission must carry the displayed run address and
 * optimistic revisions (`mutation`) so the backend appends to the exact run
 * the client is viewing — not whatever run the lineage's bound instance
 * happens to hold (typically the latest), which silently targeted the wrong
 * run when an older run was selected.
 */
import type { WorkflowKey, WorkflowSummary } from "@root/types/CtrlYokeTypes";
import type {
  ExecutionState,
  FinalStepPhase,
} from "@root/types/DashboardConstants";
import {
  inlineViewAddress,
  runViewAddress,
} from "../../fixtures/viewAddresses";
import {
  beforeAll,
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LISTBOX_OPTION_VALUE_ATTRIBUTE } from "@hooks/useListboxKeyboardNavigation";
import { EditorView } from "@codemirror/view";

// Stub HarnessIcon so this test does not depend on `?raw` SVG asset
// resolution from src/ui/icons (denied by Vite's fs allow-list when vitest is
// invoked with a bare `--root src/ui/webview-react` instead of the project
// config). The icons are irrelevant to what is asserted here.
vi.mock("@components/shared/HarnessIcon", () => ({
  HarnessIcon: () => null,
}));

// A pass-through EditorFooter that records its latest `onUpdate`, so a test
// can drive the Update handler's own guards, which a disabled button hides.
const footer = vi.hoisted(() => ({
  onUpdate: null as null | (() => void),
  runButtonText: "",
}));
vi.mock("@components/editor/EditorFooter", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<typeof import("@components/editor/EditorFooter")>();
  const RecordingFooter: typeof actual.EditorFooter = (props) => {
    footer.onUpdate = props.onUpdate;
    footer.runButtonText = props.runButtonText;
    return React.createElement(actual.EditorFooter, props);
  };
  return { ...actual, EditorFooter: RecordingFooter };
});

vi.mock("../../../hooks/useCompatibilityDiagnostics", () => ({
  useCompatibilityDiagnostics: () => ({
    isChecking: false,
    diagnostics: [
      {
        code: "compatibility.promptInputs.images.unsupported",
        severity: "warning",
        harnessId: "codex-cli",
        capability: "images",
        consumer: { kind: "queue", stepIndex: 0 },
        state: {
          fidelity: "unsupported",
          mechanism: "none",
          verification: "verified",
        },
        message: "Image prompt inputs are not supported by Codex CLI.",
        remediation: "Choose a harness with native image attachment support.",
      },
    ],
  }),
}));

import {
  StepEditor,
  type PromptFileAction,
} from "@components/editor/StepEditor";
import { usePromptHistoryStore } from "@store/promptHistoryStore";
import {
  EDITOR_PLACEHOLDER_TEXT,
  PROMPT_HISTORY_KINDS,
} from "@root/types/DashboardConstants";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { DRAWER_PAGES } from "@/types/drawerPages";
import { useWorkflowStore } from "@store/workflowStore";
import type { WorkflowStep } from "@store/workflowStore";
import { useTerminalStore } from "@store/terminalStore";
import { useSecretRegistryStore } from "@store/secretRegistryStore";
import {
  MESSAGE_TYPES,
  ACTION_TYPES,
  FINAL_STEP_PHASES,
  EXECUTION_STATES,
  STEP_STATUS,
  EDITOR_TARGET_KINDS,
} from "@/types/messages";
import {
  HARNESS_IDS,
  SECRET_REGISTRY_STATES,
  STEP_COLOR_MODES,
  STEP_TYPES,
  SESSION_KINDS,
  HEADLESS_STEER_DELIVERIES,
  TERMINAL_SESSION_STATUS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  WORKFLOW_VALIDATION_WARNING_CODES,
  INLINE_COPY_PROVENANCE_ACTIONS,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  SUB_WORKFLOW_EDITOR_FORMS,
  SUB_WORKFLOW_EDITOR_LABELS,
  INLINE_PROJECTION_UI_TEXT,
} from "@root/types/DashboardConstants";

// The vscode mock is set up in test/setup.ts (window.vscodeApi).
const postMessageSpy = vi.fn();

beforeEach(() => {
  useEditorStore.getState().resetEditor();
  useWorkflowStore.setState({
    steps: [],
    currentStep: 0,
    executionState: EXECUTION_STATES.IDLE,
  });
  useSecretRegistryStore.getState().resetSecretRegistry();
  useUiStore.setState({
    displayedViewAddress: null,
    displayedDefinitionRevision: null,
    displayedDescriptorRevision: null,
    activeWorkflowId: null,
    toastQueue: [],
    promptPropertiesDrawerOpen: false,
    promptPropertiesActivePage: DRAWER_PAGES.HARNESS,
  });
  useTerminalStore.setState({
    sessions: {},
    activeSessionIds: {},
    headlessControlTargets: {},
  });
  (
    window.vscodeApi as unknown as { postMessage: ReturnType<typeof vi.fn> }
  ).postMessage = postMessageSpy;
  postMessageSpy.mockClear();
});

function findExecutePromptMessage(): Record<string, unknown> | undefined {
  return postMessageSpy.mock.calls.find(
    ([msg]) => (msg as { type?: string }).type === MESSAGE_TYPES.EXECUTE_PROMPT
  )?.[0] as Record<string, unknown> | undefined;
}

function findNewWorkflowMessage(): Record<string, unknown> | undefined {
  return postMessageSpy.mock.calls.find(
    ([msg]) =>
      (msg as { type?: string }).type === MESSAGE_TYPES.RUN_IN_NEW_WORKFLOW
  )?.[0] as Record<string, unknown> | undefined;
}

describe("StepEditor accessibility names", () => {
  it("names the prompt editor and primary footer actions by role", () => {
    render(<StepEditor />);

    expect(
      screen.getByRole("textbox", { name: "Prompt editor" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Toggle prompt properties" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Append$/ })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Run$/ })).toBeInTheDocument();
  });
});

describe("StepEditor persisted draft restore", () => {
  it("keeps a reply started while collapsed when the editor remounts", () => {
    const vscodeApi = window.vscodeApi as unknown as {
      getState: ReturnType<typeof vi.fn>;
    };
    const originalGetState = vscodeApi.getState;
    // The collapsed editor never saved the reply, so the persisted draft is
    // older than the live store.
    vscodeApi.getState = vi.fn(() => ({
      editorState: {
        selectionTarget: { kind: EDITOR_TARGET_KINDS.NEW_PROMPT },
        selectedPromptIndex: null,
        promptText: "",
        replyContext: null,
        properties: {},
      },
    }));
    try {
      const firstMount = render(<StepEditor />);
      firstMount.unmount(); // collapse

      act(() => {
        useEditorStore.getState().startReplyToStep({
          properties: {
            ...useEditorStore.getState().properties,
            harness: HARNESS_IDS.CLAUDE_CLI,
            resumeSession: true,
            sessionId: "session-final",
          },
          sessionId: "session-final",
          harness: HARNESS_IDS.CLAUDE_CLI,
          sourceLabel: "Final step",
        });
      });

      render(<StepEditor />); // expand

      const state = useEditorStore.getState();
      expect(state.replyContext).toMatchObject({
        sessionId: "session-final",
        sourceLabel: "Final step",
      });
      expect(state.properties.sessionId).toBe("session-final");
      expect(state.properties.resumeSession).toBe(true);
    } finally {
      vscodeApi.getState = originalGetState;
    }
  });
});

describe("StepEditor pending image pastes", () => {
  beforeAll(() => {
    // jsdom has no Range layout; CodeMirror measures after a scrollIntoView.
    if (!Range.prototype.getClientRects) {
      Object.defineProperty(Range.prototype, "getClientRects", {
        configurable: true,
        value: () => [],
      });
    }
  });

  function pasteImage(container: HTMLElement) {
    vi.stubGlobal(
      "FileReader",
      class {
        result = "data:image/png;base64,AQ==";
        onload: (() => unknown) | null = null;
        readAsDataURL() {
          this.onload?.();
        }
      }
    );
    fireEvent.paste(container.querySelector(".cm-content") as HTMLElement, {
      clipboardData: {
        items: [
          {
            type: "image/png",
            getAsFile: () =>
              new File(["image"], "paste.png", { type: "image/png" }),
          },
        ],
      },
    });
    return postMessageSpy.mock.calls
      .map(([message]) => message as { type?: string; seq?: number })
      .filter((message) => message.type === MESSAGE_TYPES.SAVE_PASTED_IMAGE)
      .slice(-1)[0]!;
  }

  it("applies the reply after a reconnect re-addresses the workflow under a draft", async () => {
    const { container } = render(<StepEditor />);
    const request = pasteImage(container);
    const uiStateBefore = useUiStore.getState();
    // What a reconnect's snapshot does while the new-step draft stays put.
    act(() =>
      useUiStore.setState({
        activeWorkflowId: "inst:after-reconnect",
        appliedViewAddress: { workflowKey: "wf", kind: "run", runRef: "run-1" },
      } as never)
    );
    act(() => useEditorStore.getState().setPromptName("re-render"));
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: MESSAGE_TYPES.PASTED_IMAGE_SAVED,
            seq: request.seq,
            relativePath: "a.png",
          },
        })
      );
    });
    expect(useEditorStore.getState().promptText).toBe("@a.png ");
    act(() => useUiStore.setState(uiStateBefore));
  });

  it("does not send a prompt whose image is still being saved", () => {
    const { container } = render(<StepEditor />);
    pasteImage(container);
    const draft = useEditorStore.getState().promptText;
    fireEvent.keyDown(container.querySelector(".cm-content") as HTMLElement, {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      ctrlKey: true,
      shiftKey: true,
    });
    expect(
      postMessageSpy.mock.calls.some(
        ([message]) =>
          (message as { type?: string }).type === MESSAGE_TYPES.EXECUTE_PROMPT
      )
    ).toBe(false);
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("still being saved"),
      })
    );
    expect(useEditorStore.getState().promptText).toBe(draft);
  });
});

describe("StepEditor bulk mode draft isolation", () => {
  it("shows an empty editor without changing prompt text or pending step drafts", async () => {
    const steps = [{ prompt: "one" }, { prompt: "two" }];
    useWorkflowStore.getState().setPrompts(steps);
    useEditorStore.getState().selectPrompt(0, steps[0]);
    useEditorStore.getState().setPromptText("unsaved selected-step draft");
    useEditorStore.getState().extendMultiSelectionByRange(1);
    const promptTextBefore = useEditorStore.getState().promptText;
    const pendingEditsBefore = useEditorStore.getState().pendingEdits;

    const { container } = render(
      <StepEditor isBulkMode bulkPlaceholder="2 prompts selected" />
    );

    await waitFor(() => {
      expect(container.querySelector(".cm-placeholder")?.textContent).toBe(
        "2 prompts selected"
      );
    });
    expect(useEditorStore.getState().promptText).toBe(promptTextBefore);
    expect(useEditorStore.getState().pendingEdits).toEqual(pendingEditsBefore);
    const editorElement = container.querySelector(".cm-editor");
    expect(
      EditorView.findFromDOM(editorElement as HTMLElement)?.state.doc.toString()
    ).toBe("");
  });
});

describe("StepEditor workflow schema warnings", () => {
  it("renders schema warnings with the shared FieldDiagnostic component", () => {
    useWorkflowStore.setState({
      schemaWarnings: [
        {
          code: WORKFLOW_VALIDATION_WARNING_CODES.UNKNOWN_PROPERTY,
          propertyPointer: "/harnes",
          message: "Unknown property 'harnes' at /harnes.",
        },
      ],
    });

    render(<StepEditor />);

    expect(
      screen.getByText("Unknown property 'harnes' at /harnes.")
    ).toBeInTheDocument();
  });
});

describe("StepEditor prior-context parallel-group boundary", () => {
  it("uses the group start for preview requests from a group member", async () => {
    const steps = Array.from({ length: 5 }, (_, index) => ({
      prompt: `step ${index + 1}`,
    }));
    useWorkflowStore.setState({
      steps,
      parallelGroups: [
        { id: "group-1", startIndex: 2, endIndex: 4, failFast: false },
      ],
    });
    useEditorStore
      .getState()
      .selectPrompt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 4 },
        { prompt: "$previous:3" }
      );

    const { container } = render(<StepEditor />);
    const priorContextChip = await waitFor(() => {
      const chip = container.querySelector<HTMLElement>(
        '.cm-link[data-type="priorContext"]'
      );
      expect(chip).not.toBeNull();
      return chip!;
    });
    await waitFor(() => {
      expect(container.querySelector(".cm-lintRange-info")).not.toBeNull();
    });
    // A text link (not a chip) opens on Ctrl/Cmd+Click, as in VS Code.
    fireEvent.click(priorContextChip, { ctrlKey: true });

    await waitFor(() => {
      expect(
        postMessageSpy.mock.calls
          .map(([message]) => message as Record<string, unknown>)
          .find(
            (message) =>
              message.type === MESSAGE_TYPES.REQUEST_PRIOR_CONTEXT_PREVIEW
          )
      ).toMatchObject({
        type: MESSAGE_TYPES.REQUEST_PRIOR_CONTEXT_PREVIEW,
        ref: "previous:3",
        stepCount: 2,
      });
    });
  });

  it("keeps the selected queue index as the boundary outside a group", () => {
    useWorkflowStore.setState({
      steps: Array.from({ length: 5 }, (_, index) => ({
        prompt: `step ${index + 1}`,
      })),
      parallelGroups: [
        { id: "group-1", startIndex: 1, endIndex: 2, failFast: false },
      ],
    });
    useEditorStore
      .getState()
      .selectPrompt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 4 },
        { prompt: "$previous:3" }
      );

    const { container } = render(<StepEditor />);
    const chip = container.querySelector<HTMLElement>(
      '.cm-link[data-type="priorContext"]'
    );
    expect(chip).not.toBeNull();
    fireEvent.click(chip!, { ctrlKey: true });

    expect(
      postMessageSpy.mock.calls
        .map(([message]) => message as Record<string, unknown>)
        .find(
          (message) =>
            message.type === MESSAGE_TYPES.REQUEST_PRIOR_CONTEXT_PREVIEW
        )
    ).toMatchObject({ stepCount: 4 });
  });
});

describe("StepEditor — EXECUTE_PROMPT run addressing", () => {
  it("inserts Run Next before the pending step when paused", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({
      steps: [
        { prompt: "completed", status: STEP_STATUS.COMPLETED },
        { prompt: "completed", status: STEP_STATUS.COMPLETED },
        { prompt: "next pending", status: STEP_STATUS.PENDING },
        { prompt: "later", status: STEP_STATUS.PENDING },
      ],
      currentStep: 2,
      executionState: EXECUTION_STATES.PAUSED,
    });
    useEditorStore.getState().setPromptText("insert before pending");

    render(<StepEditor />);
    await user.click(screen.getByRole("button", { name: "Run" }));

    expect(findExecutePromptMessage()).toMatchObject({
      text: "insert before pending",
      action: ACTION_TYPES.RUN_BEFORE_CURRENT,
    });
  });

  it("clears an empty prompt-mode final-step name in the update message", async () => {
    const user = userEvent.setup();
    useEditorStore.getState().selectFinalStep({
      prompt: "old final prompt",
      name: "Wrap-up",
    });
    useEditorStore.getState().setPromptText("updated final prompt");
    useEditorStore.getState().setPromptName("   ");

    render(<StepEditor />);
    await user.click(screen.getByRole("button", { name: "Update" }));

    const message = postMessageSpy.mock.calls.find(
      ([msg]) =>
        (msg as { type?: string }).type === MESSAGE_TYPES.UPDATE_FINAL_PROMPT
    )?.[0] as Record<string, unknown> | undefined;
    expect(message).toMatchObject({
      type: MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
      finalStep: { prompt: "updated final prompt" },
    });
    expect(message?.clearProperties).toContain("name");
  });

  it("attaches the displayed run mutation to a prompt submission", async () => {
    const user = userEvent.setup();
    useEditorStore.getState().setPromptText("append to the viewed run");
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      displayedDefinitionRevision: 4,
      displayedDescriptorRevision: 9,
    });

    render(<StepEditor />);
    const runButton = screen.getByRole("button", { name: "Run" });
    await user.click(runButton);

    const message = findExecutePromptMessage();
    expect(message).toMatchObject({
      type: MESSAGE_TYPES.EXECUTE_PROMPT,
      text: "append to the viewed run",
      action: ACTION_TYPES.RUN,
      mutation: {
        address: {
          workflowKey: "wf-1",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-1",
        },
        expectedDefinitionRevision: 4,
        expectedDescriptorRevision: 9,
      },
    });
  });

  it("attaches the displayed run mutation to a script final-step update", async () => {
    const user = userEvent.setup();
    useEditorStore.setState({
      selectionTarget: { kind: FINAL_STEP_PHASES.FINAL_STEP },
      stepType: STEP_TYPES.SCRIPT,
      scriptCommand: "echo done",
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      displayedDefinitionRevision: 4,
      displayedDescriptorRevision: 9,
    });

    render(<StepEditor />);
    const updateButton = screen.getByRole("button", { name: "Update" });
    await user.click(updateButton);

    const message = postMessageSpy.mock.calls.find(
      ([msg]) =>
        (msg as { type?: string }).type === MESSAGE_TYPES.UPDATE_FINAL_PROMPT
    )?.[0] as Record<string, unknown> | undefined;
    expect(message).toMatchObject({
      type: MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
      mutation: {
        address: {
          workflowKey: "wf-1",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-1",
        },
        expectedDefinitionRevision: 4,
        expectedDescriptorRevision: 9,
      },
    });
  });

  it("coordinates a completed-step edit in one update message instead of posting a stale rewind", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({
      steps: [
        { prompt: "completed prefix", status: STEP_STATUS.COMPLETED },
        { prompt: "completed suffix", status: STEP_STATUS.COMPLETED },
      ],
      currentStep: 2,
      executionState: EXECUTION_STATES.COMPLETED,
    });
    useEditorStore
      .getState()
      .selectPrompt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
        { prompt: "completed suffix" }
      );
    useEditorStore.getState().setPromptText("edited suffix");
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 7,
    });

    render(<StepEditor />);
    const updateButton = screen.getByRole("button", { name: "Update" });
    await user.click(updateButton);

    const updateMessages = postMessageSpy.mock.calls
      .map(([message]) => message as Record<string, unknown>)
      .filter((message) => message.type === MESSAGE_TYPES.UPDATE_PROMPT);
    expect(updateMessages).toHaveLength(1);
    expect(updateMessages[0]).toMatchObject({
      index: 1,
      text: "edited suffix",
      rewindCompletedStep: true,
      mutation: {
        address: {
          workflowKey: "wf-1",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-1",
        },
        expectedDefinitionRevision: 2,
        expectedDescriptorRevision: 7,
      },
    });
    expect(
      postMessageSpy.mock.calls.some(
        ([message]) =>
          (message as { type?: string }).type ===
          MESSAGE_TYPES.SET_START_POSITION
      )
    ).toBe(false);
  });

  it("sends a color-only message for a completed step recolor", async () => {
    const user = userEvent.setup();
    const originalStep = {
      prompt: "completed suffix",
      color: "#111111",
      status: STEP_STATUS.COMPLETED,
    };
    useWorkflowStore.setState({
      steps: [originalStep],
      currentStep: 1,
      executionState: EXECUTION_STATES.COMPLETED,
    });
    useEditorStore
      .getState()
      .selectPrompt({ kind: FINAL_STEP_PHASES.QUEUE, index: 0 }, originalStep);
    useEditorStore.getState().setProperty("color", "#abcdef");
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 7,
    });

    render(<StepEditor />);
    const updateButton = screen.getByRole("button", { name: "Update" });
    await user.click(updateButton);

    const colorMessages = postMessageSpy.mock.calls
      .map(([message]) => message as Record<string, unknown>)
      .filter((message) => message.type === MESSAGE_TYPES.UPDATE_STEP_COLOR);
    expect(colorMessages).toHaveLength(1);
    expect(colorMessages[0]).toMatchObject({
      type: MESSAGE_TYPES.UPDATE_STEP_COLOR,
      indices: [0],
      color: "#abcdef",
      mutation: {
        address: {
          workflowKey: "wf-1",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-1",
        },
        expectedDefinitionRevision: 2,
        expectedDescriptorRevision: 7,
      },
    });
    expect(colorMessages[0]).not.toHaveProperty("text");
    expect(colorMessages[0]).not.toHaveProperty("properties");
    expect(colorMessages[0]).not.toHaveProperty("rewindCompletedStep");
  });

  it("uses UPDATE_STEP_COLOR for a color-only bulk patch", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({
      steps: [{ prompt: "one" }, { prompt: "two" }],
    });
    useEditorStore.setState({
      multiSelection: { indices: [0, 1], anchorIndex: 0 },
      bulkPatch: { color: "#abcdef" },
      isDirty: true,
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 7,
    });

    render(<StepEditor isBulkMode canBulkUpdate />);
    await user.click(screen.getByRole("button", { name: "Update" }));

    const messages = postMessageSpy.mock.calls.map(
      ([message]) => message as Record<string, unknown>
    );
    expect(
      messages.find(
        (message) => message.type === MESSAGE_TYPES.UPDATE_STEP_COLOR
      )
    ).toMatchObject({
      type: MESSAGE_TYPES.UPDATE_STEP_COLOR,
      indices: [0, 1],
      color: "#abcdef",
    });
    expect(
      messages.some((message) => message.type === MESSAGE_TYPES.UPDATE_STEPS)
    ).toBe(false);
  });

  it("uses UPDATE_STEPS for an enabled bulk patch", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({
      steps: [{ prompt: "one" }, { prompt: "two" }],
    });
    useEditorStore.setState({
      multiSelection: { indices: [0, 1], anchorIndex: 0 },
      bulkPatch: { enabled: false, harness: undefined, model: "gpt-5" },
      isDirty: true,
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 7,
    });

    render(<StepEditor isBulkMode canBulkUpdate />);
    await user.click(screen.getByRole("button", { name: "Update" }));

    const message = postMessageSpy.mock.calls
      .map(([candidate]) => candidate as Record<string, unknown>)
      .find((candidate) => candidate.type === MESSAGE_TYPES.UPDATE_STEPS);
    expect(message).toMatchObject({
      type: MESSAGE_TYPES.UPDATE_STEPS,
      indices: [0, 1],
      properties: { enabled: false, model: "gpt-5" },
      clearProperties: ["harness"],
    });
  });

  it("omits the mutation when no persisted draft/run view is displayed", async () => {
    const user = userEvent.setup();
    useEditorStore.getState().setPromptText("fresh ephemeral prompt");

    render(<StepEditor />);
    const runButton = screen.getByRole("button", { name: "Run" });
    await user.click(runButton);

    const message = findExecutePromptMessage();
    expect(message).toBeDefined();
    expect(message).not.toHaveProperty("mutation");
  });
});

describe("StepEditor — Recent Prompts", () => {
  it("loads a recent prompt from the editor's right-click menu", () => {
    usePromptHistoryStore.setState({ entries: [] });
    usePromptHistoryStore
      .getState()
      .record("queued to the wrong workflow", PROMPT_HISTORY_KINDS.SENT);
    useEditorStore.setState({ promptText: "unsent" });

    const { container } = render(<StepEditor />);
    const editor = container.querySelector(".codemirror-editor");
    expect(editor).not.toBeNull();
    fireEvent.contextMenu(editor!, { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Recent Prompts" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "queued to the wrong workflow" })
    );

    expect(useEditorStore.getState().promptText).toBe(
      "queued to the wrong workflow"
    );
    expect(usePromptHistoryStore.getState().entries[0]?.text).toBe("unsent");
  });
});

describe("StepEditor — Run in New Workflow", () => {
  it("posts the composed prompt payload and clears the draft", async () => {
    const user = userEvent.setup();
    useEditorStore.setState({
      promptText: "start an isolated workflow",
      promptName: "Isolated workflow",
      properties: {
        ...useEditorStore.getState().properties,
        harness: HARNESS_IDS.CLAUDE_CLI,
        model: "model-from-draft",
      },
    });

    render(<StepEditor />);
    const runButton = screen.getByRole("button", { name: "Run" });
    runButton.focus();
    await user.keyboard("{ArrowDown}");
    await user.click(
      screen.getByRole("option", { name: "Run in New Workflow" })
    );

    expect(findNewWorkflowMessage()).toMatchObject({
      type: MESSAGE_TYPES.RUN_IN_NEW_WORKFLOW,
      text: "start an isolated workflow",
      promptName: "Isolated workflow",
      properties: {
        harness: HARNESS_IDS.CLAUDE_CLI,
        model: "model-from-draft",
      },
    });
    expect(useEditorStore.getState().promptText).toBe("");
    expect(useEditorStore.getState().promptName).toBe("");
    expect(usePromptHistoryStore.getState().entries[0]).toMatchObject({
      text: "start an isolated workflow",
      kind: PROMPT_HISTORY_KINDS.SENT,
    });
    // Clearing the draft must not wipe the state other stores persist
    // beside it (layout, workspace file drafts, Recent Prompts).
    expect(
      (
        window.vscodeApi as unknown as {
          setState: ReturnType<typeof vi.fn>;
        }
      ).setState
    ).not.toHaveBeenCalledWith(null);
  });

  it("posts script drafts with the same script properties as Run", async () => {
    const user = userEvent.setup();
    useEditorStore.setState({
      stepType: STEP_TYPES.SCRIPT,
      scriptCommand: "npm run isolated",
      promptName: "Isolated script",
      scriptEnv: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
      properties: {
        ...useEditorStore.getState().properties,
        secrets: ["DEPLOY_TOKEN"],
      },
    });

    render(<StepEditor />);
    const runButton = screen.getByRole("button", { name: "Run" });
    runButton.focus();
    await user.keyboard("{ArrowDown}");
    await user.click(
      screen.getByRole("option", { name: "Run in New Workflow" })
    );

    expect(findNewWorkflowMessage()).toMatchObject({
      type: MESSAGE_TYPES.RUN_IN_NEW_WORKFLOW,
      text: "npm run isolated",
      promptName: "Isolated script",
      properties: {
        type: STEP_TYPES.SCRIPT,
        env: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
        secrets: ["DEPLOY_TOKEN"],
      },
    });
    expect(useEditorStore.getState().scriptCommand).toBe("");
  });

  it("omits reply session fields when submitting a script draft", async () => {
    const editor = useEditorStore.getState();
    editor.startReplyToStep({
      properties: {
        ...editor.properties,
        harness: "claude-cli",
        resumeSession: true,
        sessionId: "reply-session",
      },
      sessionId: "reply-session",
      harness: "claude-cli",
      sourceLabel: "Step 2",
    });
    useEditorStore.getState().setStepType(STEP_TYPES.SCRIPT);
    useEditorStore.getState().setScriptCommand("npm run deploy");

    render(<StepEditor />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Run" }));

    const properties = findExecutePromptMessage()?.properties as
      Record<string, unknown> | undefined;
    expect(properties).toMatchObject({ type: STEP_TYPES.SCRIPT });
    expect(properties).not.toHaveProperty("harness");
    expect(properties).not.toHaveProperty("resumeSession");
    expect(properties).not.toHaveProperty("sessionId");
  });

  it("shows a switch-back toast only after the new workflow becomes active", async () => {
    const user = userEvent.setup();
    useEditorStore.getState().setPromptText("spin off this prompt");
    useUiStore.setState({ activeWorkflowId: "source-instance" });
    useWorkflowStore.setState({
      fileName: "source.ctrlyoke.json",
      workflowName: "Source workflow",
    });

    render(<StepEditor />);
    const runButton = screen.getByRole("button", { name: "Run" });
    runButton.focus();
    await user.keyboard("{ArrowDown}");
    await user.click(
      screen.getByRole("option", { name: "Run in New Workflow" })
    );

    expect(useUiStore.getState().toastQueue).toHaveLength(0);
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED,
          workflowId: "new-instance",
        },
      })
    );

    await waitFor(() => {
      expect(useUiStore.getState().toastQueue[0]).toMatchObject({
        message:
          "Started 'spin off this prompt' — 'Source workflow' is still running",
        action: { label: "Switch back" },
      });
    });

    useUiStore.getState().toastQueue[0].action?.onClick();
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SWITCH_WORKFLOW,
      workflowId: "source-instance",
    });
  });
});

describe("StepEditor — Run in Parallel", () => {
  function enableParallelDispatch() {
    useUiStore.setState({ activeWorkflowId: "workflow-1" });
    useWorkflowStore.setState({
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      activeStepIndices: [1],
      finalStepPhase: null,
    });
    useSettingsStore.setState((state) => ({
      globalSettings: {
        ...state.globalSettings,
        effectiveParallelGroupWidth: 2,
      },
    }));
  }

  it("posts RUN_PARALLEL and clears the draft", async () => {
    const user = userEvent.setup();
    enableParallelDispatch();
    useEditorStore.getState().setPromptText("run beside the active step");

    render(<StepEditor />);
    const runButton = screen.getByRole("button", { name: "Run" });
    runButton.focus();
    await user.keyboard("{ArrowDown}");
    await user.click(screen.getByRole("option", { name: "Run in Parallel" }));

    expect(findExecutePromptMessage()).toMatchObject({
      type: MESSAGE_TYPES.EXECUTE_PROMPT,
      text: "run beside the active step",
      action: ACTION_TYPES.RUN_PARALLEL,
    });
    expect(useEditorStore.getState().promptText).toBe("");
  });

  it("restores the draft when the backend rejects the dispatch", async () => {
    const user = userEvent.setup();
    enableParallelDispatch();
    useEditorStore.getState().setPromptText("keep this if admission fails");

    render(<StepEditor />);
    const runButton = screen.getByRole("button", { name: "Run" });
    runButton.focus();
    await user.keyboard("{ArrowDown}");
    await user.click(screen.getByRole("option", { name: "Run in Parallel" }));

    expect(useEditorStore.getState().promptText).toBe("");
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
          text: "keep this if admission fails",
        },
      })
    );

    await waitFor(() => {
      expect(useEditorStore.getState().promptText).toBe(
        "keep this if admission fails"
      );
    });
  });
});

describe("StepEditor — Run menu shortcuts", () => {
  function pressAltShiftEnter(container: HTMLElement, ctrlKey = false) {
    fireEvent.keyDown(container.querySelector(".cm-content") as HTMLElement, {
      key: "Enter",
      ctrlKey,
      altKey: true,
      shiftKey: true,
    });
  }

  function startRunningStep() {
    useUiStore.setState({ activeWorkflowId: "workflow-1" });
    useWorkflowStore.setState({
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      activeStepIndices: [1],
      finalStepPhase: null,
    });
    useSettingsStore.setState((state) => ({
      globalSettings: {
        ...state.globalSettings,
        effectiveParallelGroupWidth: 2,
      },
    }));
  }

  it("runs in parallel with Alt+Shift+Enter", () => {
    startRunningStep();
    useEditorStore.getState().setPromptText("beside it");
    const { container } = render(<StepEditor />);

    pressAltShiftEnter(container);

    expect(findExecutePromptMessage()).toMatchObject({
      text: "beside it",
      action: ACTION_TYPES.RUN_PARALLEL,
    });
    expect(findNewWorkflowMessage()).toBeUndefined();
    expect(useEditorStore.getState().promptText).toBe("");
  });

  it("keeps the draft when no step is running to run beside", () => {
    useWorkflowStore.setState({
      executionState: EXECUTION_STATES.IDLE,
      activeStepIndices: [],
    });
    useEditorStore.getState().setPromptText("nothing to join");
    const { container } = render(<StepEditor />);

    pressAltShiftEnter(container);

    expect(findExecutePromptMessage()).toBeUndefined();
    expect(useEditorStore.getState().promptText).toBe("nothing to join");
  });

  it("runs in a new workflow with Ctrl+Alt+Shift+Enter", () => {
    startRunningStep();
    useEditorStore.getState().setPromptText("on its own");
    const { container } = render(<StepEditor />);

    pressAltShiftEnter(container, true);

    expect(findNewWorkflowMessage()).toMatchObject({ text: "on its own" });
    expect(findExecutePromptMessage()).toBeUndefined();
    expect(useEditorStore.getState().promptText).toBe("");
  });

  it("does nothing while editing an existing step, which has no Run menu", () => {
    startRunningStep();
    useEditorStore.setState({
      selectionTarget: { kind: "queue", index: 2 },
      promptText: "an existing step",
    });
    const { container } = render(<StepEditor />);

    pressAltShiftEnter(container);
    pressAltShiftEnter(container, true);

    expect(findExecutePromptMessage()).toBeUndefined();
    expect(findNewWorkflowMessage()).toBeUndefined();
  });
});

describe("StepEditor — Send Steer Message", () => {
  function enableSteerDispatch() {
    useUiStore.setState({ activeWorkflowId: "workflow-1" });
    useTerminalStore.setState({
      sessions: {
        "workflow-1": [
          {
            id: "session-1",
            workflowId: "workflow-1",
            stepName: "Step 1",
            stepIndex: 0,
            kind: SESSION_KINDS.AI_CLI,
            harnessId: "codex-cli",
            status: TERMINAL_SESSION_STATUS.RUNNING,
            isController: true,
          },
        ],
      },
      activeSessionIds: { "workflow-1": "session-1" },
    });
  }

  async function clickSteer() {
    const user = userEvent.setup();
    render(<StepEditor />);
    const runButton = screen.getByRole("button", { name: "Run" });
    runButton.focus();
    await user.keyboard("{ArrowDown}");
    await user.click(
      screen.getByRole("option", { name: "Send Steer Message" })
    );
  }

  it("posts the plain steer message and clears the draft", async () => {
    enableSteerDispatch();
    useEditorStore.getState().setPromptText("follow up immediately");

    await clickSteer();

    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SEND_STEER_MESSAGE,
      workflowId: "workflow-1",
      sessionId: "session-1",
      text: "follow up immediately",
    });
    expect(
      postMessageSpy.mock.calls.find(
        ([message]) =>
          (message as { type?: string }).type ===
          MESSAGE_TYPES.SEND_STEER_MESSAGE
      )?.[0]
    ).not.toHaveProperty("mutation");
    expect(useEditorStore.getState().promptText).toBe("");
  });

  function pressAltEnter(container: HTMLElement) {
    fireEvent.keyDown(container.querySelector(".cm-content") as HTMLElement, {
      key: "Enter",
      altKey: true,
    });
  }

  it("steers the lone live destination with Alt+Enter", () => {
    enableSteerDispatch();
    useEditorStore.getState().setPromptText("steer from the keyboard");
    const { container } = render(<StepEditor />);

    pressAltEnter(container);

    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SEND_STEER_MESSAGE,
      workflowId: "workflow-1",
      sessionId: "session-1",
      text: "steer from the keyboard",
    });
    expect(useEditorStore.getState().promptText).toBe("");
  });

  it("opens the Run menu with Alt+Enter when several steps are live", async () => {
    useUiStore.setState({ activeWorkflowId: "workflow-1" });
    useWorkflowStore.setState({ activeStepIndices: [0, 1] });
    const session = (id: string, stepIndex: number) => ({
      id,
      workflowId: "workflow-1",
      stepName: `Step ${stepIndex + 1}`,
      stepIndex,
      kind: SESSION_KINDS.AI_CLI,
      harnessId: "codex-cli" as const,
      status: TERMINAL_SESSION_STATUS.RUNNING,
      isController: true,
    });
    useTerminalStore.setState({
      sessions: { "workflow-1": [session("pty-1", 0), session("pty-2", 1)] },
      activeSessionIds: { "workflow-1": "pty-1" },
    });
    useEditorStore.getState().setPromptText("which step?");
    const { container } = render(<StepEditor />);

    pressAltEnter(container);

    expect(
      await screen.findByRole("option", { name: /^Steer Step 1/ })
    ).toBeInTheDocument();
    expect(postMessageSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.SEND_STEER_MESSAGE })
    );
  });

  it("reads Run Next on a running workflow with nothing pending", () => {
    useEditorStore.setState({ hasActiveQueue: true });
    useWorkflowStore.setState({ executionState: EXECUTION_STATES.RUNNING });
    useEditorStore.getState().setPromptText("draft");
    render(<StepEditor />);

    const run = screen.getByRole("button", { name: "Run" });
    expect(footer.runButtonText).toBe("Run Next");
    // A narrow footer adds the menu-gesture hint after it.
    expect(run.title).toMatch(
      /^Append step to the end of the queue, to run when the current step finishes \(Ctrl\+Enter\)/
    );
    expect(screen.getByRole("button", { name: "Append" }).title).toBe(
      "Append step to the end of the queue without starting the workflow (Ctrl+Shift+Enter)"
    );
  });

  it("points Run's tooltip at the steer shortcut while a step is live", () => {
    enableSteerDispatch();
    useEditorStore.getState().setPromptText("draft");
    render(<StepEditor />);

    expect(screen.getByRole("button", { name: "Run" }).title).toContain(
      "press Alt+Enter to steer"
    );
  });

  it("uses the control session id when steering a headless step", async () => {
    useUiStore.setState({ activeWorkflowId: "workflow-1" });
    useTerminalStore.getState().updateHeadlessControlTarget({
      type: MESSAGE_TYPES.HEADLESS_CONTROL_TARGET_CHANGED,
      workflowId: "workflow-1",
      controlSessionId: "control-1",
      stepIndex: 0,
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      steerDelivery: HEADLESS_STEER_DELIVERIES.INJECT,
      isOpen: true,
    });
    useWorkflowStore.setState({
      executionState: EXECUTION_STATES.RUNNING,
      activeStepIndices: [0],
    });
    useEditorStore.getState().setPromptText("headless follow-up");

    await clickSteer();

    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SEND_STEER_MESSAGE,
      workflowId: "workflow-1",
      sessionId: "control-1",
      text: "headless follow-up",
    });
  });

  it("restores the draft when the steer dispatch is rejected", async () => {
    enableSteerDispatch();
    useEditorStore.getState().setPromptText("restore this steer");

    await clickSteer();
    expect(useEditorStore.getState().promptText).toBe("");

    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
          text: "restore this steer",
        },
      })
    );

    await waitFor(() => {
      expect(useEditorStore.getState().promptText).toBe("restore this steer");
    });
  });

  it("restores a failed queued-step steer through the new-step draft path", async () => {
    const queuedStep = {
      type: STEP_TYPES.PROMPT,
      name: "Queued step",
      prompt: "queued steer text",
      enabled: true,
    } as WorkflowStep;
    useEditorStore.getState().setPromptText("unsent editor draft");
    render(<StepEditor />);

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
            text: "queued steer text",
            origin: { kind: "queuedStep", stepIndex: 2, step: queuedStep },
          },
        })
      );
    });

    expect(useEditorStore.getState().promptText).toBe("queued steer text");
    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: EDITOR_TARGET_KINDS.NEW_PROMPT,
    });
    expect(usePromptHistoryStore.getState().entries).toContainEqual(
      expect.objectContaining({
        text: "unsent editor draft",
        kind: PROMPT_HISTORY_KINDS.DRAFT,
      })
    );
  });

  it("keeps a script draft and saves failed steer text to Recent Prompts", () => {
    const queuedStep = {
      type: STEP_TYPES.PROMPT,
      name: "Queued step",
      prompt: "queued steer text",
      enabled: true,
    } as WorkflowStep;
    useEditorStore.getState().setStepType(STEP_TYPES.SCRIPT);
    useEditorStore.getState().setScriptCommand("npm run deploy -- --prod");
    render(<StepEditor />);

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
            text: "queued steer text",
            origin: { kind: "queuedStep", stepIndex: 2, step: queuedStep },
          },
        })
      );
    });

    expect(useEditorStore.getState().stepType).toBe(STEP_TYPES.SCRIPT);
    expect(useEditorStore.getState().scriptCommand).toBe(
      "npm run deploy -- --prod"
    );
    expect(useEditorStore.getState().savedNewPromptState).toBeNull();
    expect(usePromptHistoryStore.getState().entries).toContainEqual(
      expect.objectContaining({
        text: "queued steer text",
        kind: PROMPT_HISTORY_KINDS.DRAFT,
      })
    );
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK,
        message: expect.stringContaining("Recent Prompts"),
      })
    );
  });

  it("keeps another step's in-progress edit when restoring a failed queued steer", () => {
    const editedStep = {
      type: STEP_TYPES.PROMPT,
      name: "Editing step",
      prompt: "saved text",
      enabled: true,
    } as WorkflowStep;
    const queuedStep = {
      type: STEP_TYPES.PROMPT,
      name: "Queued step",
      prompt: "queued steer text",
      enabled: true,
    } as WorkflowStep;
    useEditorStore.getState().enterEditMode(0, editedStep);
    useEditorStore.getState().setPromptText("in-progress edit");
    const shiftedStep = {
      type: STEP_TYPES.PROMPT,
      name: "Shifted step",
      prompt: "shifted saved text",
      enabled: true,
    } as WorkflowStep;
    useEditorStore.getState().enterEditMode(2, shiftedStep);
    useEditorStore.getState().setPromptText("another shifted edit");
    useEditorStore.getState().deselect();
    render(<StepEditor />);

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
            text: "queued steer text",
            origin: { kind: "queuedStep", stepIndex: 2, step: queuedStep },
          },
        })
      );
    });

    expect(useEditorStore.getState().promptText).toBe("queued steer text");
    expect(useEditorStore.getState().pendingEdits["queue:0"]?.promptText).toBe(
      "in-progress edit"
    );
    expect(useEditorStore.getState().pendingEdits["queue:2"]?.promptText).toBe(
      "another shifted edit"
    );
  });
});

describe("StepEditor — prompt-file action", () => {
  function renderWithAction() {
    let action: PromptFileAction | null = null;
    render(
      <StepEditor
        onPromptFileActionChange={(nextAction) => {
          action = nextAction;
        }}
      />
    );
    return () => action;
  }

  it("keeps the editor text until conversion succeeds, then persists and opens the file", async () => {
    useEditorStore.getState().setPromptText("exact text\nwith whitespace\n");
    const getAction = renderWithAction();

    await waitFor(() =>
      expect(getAction()?.tooltip).toBe("Convert to prompt file")
    );
    getAction()?.onClick();

    const request = postMessageSpy.mock.calls.find(
      ([message]) =>
        (message as { type?: string }).type ===
        MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE
    )?.[0] as { seq: number; text: string };
    expect(request.text).toBe("exact text\nwith whitespace\n");
    expect(useEditorStore.getState().promptText).toBe(
      "exact text\nwith whitespace\n"
    );

    fireEvent(
      window,
      new MessageEvent("message", {
        data: {
          type: MESSAGE_TYPES.PROMPT_FILE_CREATED,
          seq: request.seq,
          reference: "./.ctrlyoke/prompts/exact-text.prompt.md",
          resolvedPath: "C:/workspace/.ctrlyoke/prompts/exact-text.prompt.md",
        },
      })
    );

    await waitFor(() =>
      expect(useEditorStore.getState().promptText).toBe(
        "./.ctrlyoke/prompts/exact-text.prompt.md"
      )
    );
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_PROMPT_FILE,
      path: "C:/workspace/.ctrlyoke/prompts/exact-text.prompt.md",
    });
  });

  it("leaves the editor unchanged when conversion fails or a late reply arrives", async () => {
    useEditorStore.getState().setPromptText("keep this text");
    const getAction = renderWithAction();
    await waitFor(() =>
      expect(getAction()?.tooltip).toBe("Convert to prompt file")
    );
    getAction()?.onClick();
    const request = postMessageSpy.mock.calls.find(
      ([message]) =>
        (message as { type?: string }).type ===
        MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE
    )?.[0] as { seq: number };

    fireEvent(
      window,
      new MessageEvent("message", {
        data: {
          type: MESSAGE_TYPES.PROMPT_FILE_CREATED,
          seq: request.seq + 1,
          reference: "./late.prompt.md",
          resolvedPath: "C:/late.prompt.md",
        },
      })
    );
    expect(useEditorStore.getState().promptText).toBe("keep this text");

    fireEvent(
      window,
      new MessageEvent("message", {
        data: {
          type: MESSAGE_TYPES.PROMPT_FILE_CREATED,
          seq: request.seq,
          error: "No workspace folder open",
        },
      })
    );
    expect(useEditorStore.getState().promptText).toBe("keep this text");
  });

  it("offers no prompt-file action for an inline workflow step", () => {
    useEditorStore.getState().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: { prompt: "Implement the lane" },
    });
    const getAction = renderWithAction();

    // The wrapped prompt is edited in the projection, not loaded here.
    expect(useEditorStore.getState().promptText).toBe("");
    expect(getAction()).toBeNull();
  });

  // Saving the reference is an `UPDATE_PROMPT` with no `type`, which would
  // replace the workflow step with a plain prompt step.
  it("does not save a conversion reply once the step became an inline workflow step", async () => {
    useEditorStore.getState().enterEditMode(0, { prompt: "convert me" });
    const getAction = renderWithAction();
    await waitFor(() =>
      expect(getAction()?.tooltip).toBe("Convert to prompt file")
    );
    getAction()?.onClick();
    const request = postMessageSpy.mock.calls.find(
      ([message]) =>
        (message as { type?: string }).type ===
        MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE
    )?.[0] as { seq: number };

    act(() => {
      useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
    });
    expect(getAction()).toBeNull();
    act(() =>
      fireEvent(
        window,
        new MessageEvent("message", {
          data: {
            type: MESSAGE_TYPES.PROMPT_FILE_CREATED,
            seq: request.seq,
            reference: "./.ctrlyoke/prompts/convert-me.prompt.md",
            resolvedPath: "C:/workspace/.ctrlyoke/prompts/convert-me.prompt.md",
          },
        })
      )
    );

    expect(useEditorStore.getState().promptText).toBe("convert me");
    expect(
      postMessageSpy.mock.calls.some(
        ([message]) =>
          (message as { type?: string }).type === MESSAGE_TYPES.UPDATE_PROMPT
      )
    ).toBe(false);
  });

  it("applies a successful conversion reply after the waiting deadline", async () => {
    useEditorStore.getState().setPromptText("convert me");
    const getAction = renderWithAction();
    await waitFor(() =>
      expect(getAction()?.tooltip).toBe("Convert to prompt file")
    );
    vi.useFakeTimers();
    getAction()?.onClick();
    const request = postMessageSpy.mock.calls.find(
      ([message]) =>
        (message as { type?: string }).type ===
        MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE
    )?.[0] as { seq: number };

    act(() => vi.advanceTimersByTime(30_000));
    expect(useEditorStore.getState().promptText).toBe("convert me");

    act(() =>
      fireEvent(
        window,
        new MessageEvent("message", {
          data: {
            type: MESSAGE_TYPES.PROMPT_FILE_CREATED,
            seq: request.seq,
            reference: "./.ctrlyoke/prompts/convert-me.prompt.md",
            resolvedPath: "C:/workspace/.ctrlyoke/prompts/convert-me.prompt.md",
          },
        })
      )
    );
    expect(useEditorStore.getState().promptText).toBe(
      "./.ctrlyoke/prompts/convert-me.prompt.md"
    );
    vi.useRealTimers();
  });

  it("reports a resolved prompt file's content and refreshes it on window focus", async () => {
    useEditorStore
      .getState()
      .setPromptText("./.ctrlyoke/prompts/review.prompt.md");
    const onPromptFileContentChange = vi.fn();
    render(
      <StepEditor onPromptFileContentChange={onPromptFileContentChange} />
    );

    const latestValidationRequest = () => {
      const requests = postMessageSpy.mock.calls
        .map(([message]) => message as { type?: string; seq?: number })
        .filter((message) => message.type === MESSAGE_TYPES.VALIDATE_FILE_REF);
      return requests[requests.length - 1];
    };
    const respond = (seq: number | undefined, content: string) =>
      fireEvent(
        window,
        new MessageEvent("message", {
          data: {
            type: MESSAGE_TYPES.FILE_REF_VALIDATION,
            seq,
            filePath: "./.ctrlyoke/prompts/review.prompt.md",
            exists: true,
            isEmpty: false,
            resolvedPath: "C:/workspace/.ctrlyoke/prompts/review.prompt.md",
            content,
          },
        })
      );

    await waitFor(() => expect(latestValidationRequest()).toBeDefined());
    expect(onPromptFileContentChange).toHaveBeenLastCalledWith(null);
    respond(latestValidationRequest()!.seq, "Review @src/app.ts");
    await waitFor(() =>
      expect(onPromptFileContentChange).toHaveBeenLastCalledWith(
        "Review @src/app.ts"
      )
    );

    const firstSeq = latestValidationRequest()!.seq;
    fireEvent(window, new Event("focus"));
    await waitFor(() =>
      expect(latestValidationRequest()!.seq).toBeGreaterThan(firstSeq!)
    );
    // The silent refresh keeps the resolved state instead of going pending.
    expect(onPromptFileContentChange).toHaveBeenLastCalledWith(
      "Review @src/app.ts"
    );
    respond(latestValidationRequest()!.seq, "Review @src/app.ts again");
    await waitFor(() =>
      expect(onPromptFileContentChange).toHaveBeenLastCalledWith(
        "Review @src/app.ts again"
      )
    );
  });

  it("shows the empty-file state and opens using the latest resolved validation path", async () => {
    useEditorStore
      .getState()
      .setPromptText("./.ctrlyoke/prompts/draft.prompt.md");
    const getAction = renderWithAction();

    await waitFor(() =>
      expect(
        postMessageSpy.mock.calls.some(
          ([message]) =>
            (message as { type?: string }).type ===
            MESSAGE_TYPES.VALIDATE_FILE_REF
        )
      ).toBe(true)
    );
    const validationRequests = postMessageSpy.mock.calls
      .map(([message]) => message as { type?: string; seq?: number })
      .filter((message) => message.type === MESSAGE_TYPES.VALIDATE_FILE_REF);
    const request = validationRequests[validationRequests.length - 1]!;

    fireEvent(
      window,
      new MessageEvent("message", {
        data: {
          type: MESSAGE_TYPES.FILE_REF_VALIDATION,
          seq: request.seq,
          filePath: "./.ctrlyoke/prompts/draft.prompt.md",
          exists: true,
          isEmpty: true,
          resolvedPath: "C:/workspace/.ctrlyoke/prompts/draft.prompt.md",
        },
      })
    );

    expect(await waitFor(() => getAction()?.tooltip)).toBe("Open prompt file");
    expect(await waitFor(() => getAction()?.disabled)).toBe(false);
    expect(screen.getByText("Prompt file is empty")).toBeInTheDocument();
    getAction()?.onClick();
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_PROMPT_FILE,
      path: "C:/workspace/.ctrlyoke/prompts/draft.prompt.md",
    });
  });
});

describe("StepEditor — prompt secret grants", () => {
  it("reopens the properties drawer on the last-viewed tab", () => {
    useEditorStore
      .getState()
      .selectPrompt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        { prompt: "old prompt" }
      );
    useUiStore.getState().openPromptPropertiesDrawer();

    render(<StepEditor />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    act(() => useUiStore.getState().closePromptPropertiesDrawer());
    act(() => useUiStore.getState().openPromptPropertiesDrawer());

    expect(screen.getByRole("tab", { name: "Permissions" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
  });

  it("posts a selected secret in the UPDATE_PROMPT payload", async () => {
    useSecretRegistryStore.getState().setEntries("workspace", [
      {
        name: "API_TOKEN",
        scope: "workspace",
        state: SECRET_REGISTRY_STATES.MANAGED_AND_SET,
        usedBy: { mcpServers: [], workflows: [] },
      },
    ]);
    useEditorStore
      .getState()
      .selectPrompt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        { prompt: "old prompt" }
      );
    useEditorStore.getState().setPromptText("updated prompt");
    useUiStore.getState().openPromptPropertiesDrawer();

    render(<StepEditor />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    fireEvent.click(screen.getByRole("button", { name: "Secrets" }));
    fireEvent.click(screen.getByRole("button", { name: /API_TOKEN/ }));
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    const message = postMessageSpy.mock.calls.find(
      ([msg]) => (msg as { type?: string }).type === MESSAGE_TYPES.UPDATE_PROMPT
    )?.[0] as Record<string, unknown> | undefined;
    expect(message).toMatchObject({
      type: MESSAGE_TYPES.UPDATE_PROMPT,
      text: "updated prompt",
      properties: { secrets: ["API_TOKEN"] },
    });
  });

  it("sends secrets in clearProperties when a step override is cleared", async () => {
    useEditorStore
      .getState()
      .selectPrompt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        { prompt: "old prompt", secrets: ["API_TOKEN"] }
      );
    useEditorStore.getState().setPromptText("updated prompt");
    useEditorStore.getState().setProperty("secrets", undefined);

    render(<StepEditor />);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    const message = postMessageSpy.mock.calls.find(
      ([msg]) => (msg as { type?: string }).type === MESSAGE_TYPES.UPDATE_PROMPT
    )?.[0] as Record<string, unknown> | undefined;
    expect(message).toMatchObject({
      type: MESSAGE_TYPES.UPDATE_PROMPT,
      clearProperties: expect.arrayContaining(["secrets"]),
    });
  });

  it("does not persist an inline secret reference as a declaration", async () => {
    useEditorStore.getState().selectPrompt(
      { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      {
        prompt: "Use !INLINE_TOKEN",
        secrets: ["INLINE_TOKEN", "EXPLICIT_TOKEN"],
      }
    );
    useEditorStore.getState().setPromptText("Use !INLINE_TOKEN");

    render(<StepEditor />);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    const message = postMessageSpy.mock.calls.find(
      ([msg]) => (msg as { type?: string }).type === MESSAGE_TYPES.UPDATE_PROMPT
    )?.[0] as Record<string, unknown> | undefined;
    expect(message).toMatchObject({
      properties: { secrets: ["EXPLICIT_TOKEN"] },
    });
  });
});

describe("StepEditor — script-step properties", () => {
  beforeEach(() => {
    // The step-color field only renders when step colors are enabled;
    // default them on so color-editing tests don't depend on leftover
    // state from whichever test ran before them.
    useSettingsStore
      .getState()
      .updateGlobalSetting("stepColorMode", STEP_COLOR_MODES.UNIQUE);
  });

  function prepareScriptEditor(properties = {}) {
    useEditorStore.setState({
      selectionTarget: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      stepType: STEP_TYPES.SCRIPT,
      scriptCommand: "npm run deploy",
      properties: {
        ...useEditorStore.getState().properties,
        ...properties,
      },
    });
  }

  it("renders env, secrets, and error behavior and posts all three", async () => {
    prepareScriptEditor({
      secrets: ["DEPLOY_TOKEN"],
      errorBehavior: { onError: "continue" },
    });
    useEditorStore.getState().setScriptEnv({
      DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}",
    });

    expect(screen.queryByLabelText("script-step-env")).not.toBeInTheDocument();
    render(<StepEditor />);

    expect(screen.getByLabelText("Name for DEPLOY_TOKEN")).toHaveValue(
      "DEPLOY_TOKEN"
    );
    expect(screen.getByLabelText("Value for DEPLOY_TOKEN")).toHaveValue(
      "${secret:DEPLOY_TOKEN}"
    );
    expect(screen.getByText("Secrets")).toBeInTheDocument();
    expect(screen.getByText("Error Behavior")).toBeInTheDocument();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    const message = postMessageSpy.mock.calls.find(
      ([msg]) => (msg as { type?: string }).type === MESSAGE_TYPES.UPDATE_PROMPT
    )?.[0] as Record<string, unknown> | undefined;
    expect(message).toMatchObject({
      type: MESSAGE_TYPES.UPDATE_PROMPT,
      properties: {
        env: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
        secrets: ["DEPLOY_TOKEN"],
        errorBehavior: { onError: "continue" },
      },
    });
    expect(message?.clearProperties).not.toEqual(
      expect.arrayContaining(["env", "secrets", "errorBehavior"])
    );
  });

  it("shows a script step reference as its preset and saves it back as a reference", async () => {
    useEditorStore.setState({
      selectionTarget: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      stepType: STEP_TYPES.SCRIPT,
      scriptCommand: "",
      scriptUse: "typecheck",
      scriptParams: { TARGET: "src" },
    });
    render(<StepEditor />);

    expect(
      screen.getByRole("button", { name: /Script source/ })
    ).toHaveTextContent("typecheck");
    expect(
      screen.getByText(/isn.t defined in this workflow/)
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Script command")).not.toBeInTheDocument();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    const message = postMessageSpy.mock.calls.find(
      ([msg]) => (msg as { type?: string }).type === MESSAGE_TYPES.UPDATE_PROMPT
    )?.[0] as Record<string, unknown> | undefined;
    expect(message).toMatchObject({
      type: MESSAGE_TYPES.UPDATE_PROMPT,
      text: "typecheck",
      properties: {
        type: STEP_TYPES.SCRIPT,
        use: "typecheck",
        params: { TARGET: "src" },
      },
    });
    const sent = message?.properties as Record<string, unknown>;
    for (const field of ["script", "env", "onFail", "operator", "expected"]) {
      expect(sent).not.toHaveProperty(field);
    }
  });

  it("switches sources, edits params, and customizes while preserving step fields", () => {
    prepareScriptEditor({
      secrets: ["TOKEN"],
      color: "#123456",
      errorBehavior: { onError: "continue" },
    });
    useEditorStore.setState({
      promptName: "Check",
      scriptExecutionMode: "headless",
    });
    useSettingsStore.setState((state) => ({
      workflowProperties: {
        ...state.workflowProperties,
        conditions: {
          check: {
            usedAs: "any",
            script: "check",
            onFail: "stopWorkflow",
            params: ["TARGET"],
            env: { FIXED: "yes" },
          },
          end: { usedAs: "endCondition", script: "end" },
        },
      },
    }));
    render(<StepEditor />);
    fireEvent.click(screen.getByRole("button", { name: /Script source/ }));
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>(
        `[${LISTBOX_OPTION_VALUE_ATTRIBUTE}]`
      )
    );
    expect(
      rows.map((row) => row.getAttribute(LISTBOX_OPTION_VALUE_ATTRIBUTE))
    ).toEqual(["preset:check", "custom"]);
    fireEvent.click(rows[0].querySelector("button")!);
    expect(useEditorStore.getState().scriptUse).toBe("check");
    const param = screen.getByLabelText("TARGET");
    useEditorStore.setState({ isDirty: false });
    fireEvent.change(param, { target: { value: "src" } });
    fireEvent.blur(param);
    expect(useEditorStore.getState().scriptParams).toEqual({ TARGET: "src" });
    expect(useEditorStore.getState().isDirty).toBe(true);
    useEditorStore.setState({
      scriptMcpLiteralEnvKeys: ["TARGET", "OTHER"],
      isDirty: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "Customize" }));
    expect(useEditorStore.getState().scriptMcpLiteralEnvKeys).toEqual([
      "TARGET",
    ]);
    expect(useEditorStore.getState()).toMatchObject({
      scriptUse: undefined,
      scriptParams: undefined,
      scriptCommand: "check",
      scriptEnv: { FIXED: "yes", TARGET: "src" },
      promptName: "Check",
      scriptExecutionMode: "headless",
      properties: {
        secrets: ["TOKEN"],
        color: "#123456",
        errorBehavior: { onError: "continue" },
      },
    });
    fireEvent.click(screen.getByRole("button", { name: /Script source/ }));
    const preset = document.querySelector<HTMLElement>(
      `[${LISTBOX_OPTION_VALUE_ATTRIBUTE}="preset:check"]`
    )!;
    fireEvent.click(preset.querySelector("button")!);
    fireEvent.click(screen.getByRole("button", { name: /Script source/ }));
    const custom = document.querySelector<HTMLElement>(
      `[${LISTBOX_OPTION_VALUE_ATTRIBUTE}="custom"]`
    )!;
    useEditorStore.setState({ isDirty: false });
    fireEvent.click(custom.querySelector("button")!);
    expect(useEditorStore.getState().isDirty).toBe(true);
    expect(useEditorStore.getState().scriptUse).toBeUndefined();
  });

  it("writes script-step color through the shared property path", async () => {
    prepareScriptEditor();
    render(<StepEditor />);

    const color = screen.getByLabelText(/^Step Color, color:/);
    fireEvent.change(color, { target: { value: "#2468ac" } });
    fireEvent.blur(color);

    expect(useEditorStore.getState().properties.color).toBe("#2468ac");
    expect(useEditorStore.getState().scriptCommand).toBe("npm run deploy");

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    const message = postMessageSpy.mock.calls.find(
      ([msg]) => (msg as { type?: string }).type === MESSAGE_TYPES.UPDATE_PROMPT
    )?.[0] as Record<string, unknown> | undefined;
    expect(message).toMatchObject({
      properties: { color: "#2468ac" },
    });
  });

  it("hides the script-step color control when step colors are off", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("stepColorMode", STEP_COLOR_MODES.NONE);
    prepareScriptEditor();
    render(<StepEditor />);

    expect(screen.queryByLabelText("Step color")).not.toBeInTheDocument();

    useSettingsStore
      .getState()
      .updateGlobalSetting("stepColorMode", STEP_COLOR_MODES.UNIQUE);
  });

  it("clears an inherited script-step color instead of writing the default hex", () => {
    prepareScriptEditor({ color: "#2468ac" });
    render(<StepEditor />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Reset step color to inherit",
      })
    );

    expect(useEditorStore.getState().properties.color).toBeUndefined();
  });

  it("clears empty env, secrets, and error behavior overrides", async () => {
    prepareScriptEditor({
      secrets: ["DEPLOY_TOKEN"],
      errorBehavior: { onError: "continue" },
    });
    useEditorStore.getState().setScriptEnv({});
    render(<StepEditor />);
    useEditorStore.setState({
      properties: {
        ...useEditorStore.getState().properties,
        secrets: undefined,
        errorBehavior: undefined,
      },
    });

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    const message = postMessageSpy.mock.calls.find(
      ([msg]) => (msg as { type?: string }).type === MESSAGE_TYPES.UPDATE_PROMPT
    )?.[0] as Record<string, unknown> | undefined;
    expect(message).toMatchObject({
      clearProperties: expect.arrayContaining([
        "env",
        "secrets",
        "errorBehavior",
      ]),
    });
    expect(message?.properties).not.toHaveProperty("env");
    expect(message?.properties).not.toHaveProperty("secrets");
    expect(message?.properties).not.toHaveProperty("errorBehavior");
  });

  it("includes env, secrets, and error behavior when creating a new script step", async () => {
    useEditorStore.setState({
      stepType: STEP_TYPES.SCRIPT,
      scriptCommand: "npm run deploy",
      scriptEnv: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
      properties: {
        ...useEditorStore.getState().properties,
        secrets: ["DEPLOY_TOKEN"],
        errorBehavior: { onError: "continue" },
      },
    });

    render(<StepEditor />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Run" }));

    const message = postMessageSpy.mock.calls.find(
      ([msg]) =>
        (msg as { type?: string }).type === MESSAGE_TYPES.EXECUTE_PROMPT
    )?.[0] as Record<string, unknown> | undefined;
    expect(message).toMatchObject({
      type: MESSAGE_TYPES.EXECUTE_PROMPT,
      properties: {
        env: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
        secrets: ["DEPLOY_TOKEN"],
        errorBehavior: { onError: "continue" },
      },
    });
  });
});

describe("StepEditor — image compatibility feedback", () => {
  it("keeps image compatibility feedback beside the editable prompt", () => {
    useEditorStore
      .getState()
      .selectPrompt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        { prompt: "Review @screen.png", harness: HARNESS_IDS.CODEX_CLI }
      );

    render(<StepEditor />);

    expect(
      screen.getByText(/Image prompt inputs are not supported/)
    ).toBeVisible();
    expect(
      screen.getByText(/Image prompt inputs are not supported/)
    ).toHaveTextContent("Codex CLI");
    expect(
      document.getElementById("prompt-image-compatibility")
    ).not.toBeNull();
  });
});

describe("StepEditor — Workflow (sub-workflow step) mode", () => {
  function findMessage(type: string): Record<string, unknown> | undefined {
    return postMessageSpy.mock.calls.find(
      ([msg]) => (msg as { type?: string }).type === type
    )?.[0] as Record<string, unknown> | undefined;
  }

  it("shows the workflow file and On Fail fields and hides prompt and script sections", () => {
    useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
    render(<StepEditor />);

    expect(
      screen.getByRole("textbox", { name: /Workflow file/ })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Browse…" })).toBeInTheDocument();
    expect(screen.getByText("On Fail")).toBeInTheDocument();
    expect(screen.queryByLabelText("Script command")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Toggle prompt properties" })
    ).not.toBeInTheDocument();
  });

  it("queues a new file workflow step with its path as the text", async () => {
    useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
    useEditorStore.getState().setPromptName("Verify");
    render(<StepEditor />);

    fireEvent.change(screen.getByRole("textbox", { name: /Workflow file/ }), {
      target: { value: "workflows/verify.ctrlyoke.yaml" },
    });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Append" }));

    expect(findMessage(MESSAGE_TYPES.EXECUTE_PROMPT)).toMatchObject({
      text: "workflows/verify.ctrlyoke.yaml",
      properties: { type: STEP_TYPES.WORKFLOW },
      promptName: "Verify",
      action: ACTION_TYPES.QUEUE,
    });
    // The draft is cleared once it is sent.
    expect(useEditorStore.getState().subWorkflowPath).toBe("");
  });

  it("updates an existing file workflow step and clears reset fields", async () => {
    useEditorStore.getState().selectPrompt(
      { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: "workflows/verify.ctrlyoke.yaml",
        onFail: "continue",
        name: "Verify",
      }
    );
    useEditorStore
      .getState()
      .setSubWorkflowPath("workflows/checks.ctrlyoke.yaml");
    useEditorStore.getState().setSubWorkflowOnFail("stopWorkflow");
    render(<StepEditor />);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    const message = findMessage(MESSAGE_TYPES.UPDATE_PROMPT);
    expect(message).toMatchObject({
      index: 0,
      text: "workflows/checks.ctrlyoke.yaml",
      properties: { type: STEP_TYPES.WORKFLOW },
      promptName: "Verify",
    });
    expect(message?.properties).not.toHaveProperty("onFail");
    expect(message?.clearProperties).toEqual(
      expect.arrayContaining(["onFail", "color", "enabled"])
    );
    expect(message?.clearProperties).not.toContain("name");
  });

  it("updates a file workflow final step with the workflow key", async () => {
    useEditorStore.getState().selectFinalStep({
      type: STEP_TYPES.WORKFLOW,
      workflow: "workflows/wrap-up.ctrlyoke.yaml",
    });
    useEditorStore.getState().setSubWorkflowOnFail("continue");
    render(<StepEditor />);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    expect(findMessage(MESSAGE_TYPES.UPDATE_FINAL_PROMPT)).toMatchObject({
      finalStep: {
        type: STEP_TYPES.WORKFLOW,
        workflow: "workflows/wrap-up.ctrlyoke.yaml",
        onFail: "continue",
      },
    });
  });

  it("shows an inline workflow step as a summary card and saves its definition back as authored", async () => {
    const definition = {
      name: "Lane",
      worktree: { mode: "managed" as const },
      steps: [
        { prompt: "one" },
        { parallel: [{ prompt: "two" }, { script: "npm test" }] },
      ],
      finalStep: { prompt: "wrap up" },
    };
    useEditorStore.getState().selectPrompt(
      { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      {
        type: STEP_TYPES.WORKFLOW,
        name: "Checks",
        workflow: definition as never,
      }
    );
    render(<StepEditor />);

    expect(
      screen.getByRole("button", {
        name: SUB_WORKFLOW_EDITOR_LABELS.formInline,
      })
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("inline-workflow-summary-card")).toBeVisible();
    // Neither the wrapped steps nor a worktree are edited in the step editor.
    expect(document.getElementById("script-step-timeout")).toBeNull();
    expect(screen.queryByText(/read-only here/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Script" })).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: /Workflow file/ })
    ).not.toBeInTheDocument();
    act(() => useEditorStore.getState().setSubWorkflowOnFail("continue"));

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    const saved = findMessage(MESSAGE_TYPES.UPDATE_PROMPT) as {
      index: number;
      properties: { workflow: unknown; onFail: string };
    };
    expect(saved).toMatchObject({ index: 0, promptName: "Checks" });
    expect(saved.properties.onFail).toBe("continue");
    expect(saved.properties.workflow).toEqual(definition);
  });

  describe("the copy source a workflow step save carries (I6)", () => {
    const definition = { steps: [{ prompt: "one" }] };
    const copied = {
      action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
      source: {
        kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
        workflowKey: "source-1" as WorkflowKey,
      },
    } as const;

    function selectInline(target: FinalStepPhase) {
      const step = {
        type: STEP_TYPES.WORKFLOW,
        name: "Lane",
        workflow: definition as never,
      };
      if (target === FINAL_STEP_PHASES.QUEUE) {
        useEditorStore
          .getState()
          .selectPrompt({ kind: FINAL_STEP_PHASES.QUEUE, index: 0 }, step);
      } else {
        useEditorStore.getState().selectFinalStep(step);
      }
      render(<StepEditor />);
    }

    async function update() {
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Update" }));
    }

    it("sends a confirmed copy's source with the queue save", async () => {
      selectInline(FINAL_STEP_PHASES.QUEUE);
      act(() =>
        useEditorStore
          .getState()
          .setSubWorkflowInlineDefinition(
            { steps: [{ prompt: "copied" }] } as never,
            copied
          )
      );
      await update();
      expect(findMessage(MESSAGE_TYPES.UPDATE_PROMPT)).toMatchObject({
        index: 0,
        inlineCopy: copied,
      });
    });

    it("sends a confirmed copy's source with the final step save", async () => {
      selectInline(FINAL_STEP_PHASES.FINAL_STEP);
      act(() =>
        useEditorStore
          .getState()
          .setSubWorkflowInlineDefinition(
            { steps: [{ prompt: "copied" }] } as never,
            copied
          )
      );
      await update();
      expect(findMessage(MESSAGE_TYPES.UPDATE_FINAL_PROMPT)).toMatchObject({
        inlineCopy: copied,
      });
    });

    it("sends nothing for an inline step whose definition was not replaced", async () => {
      selectInline(FINAL_STEP_PHASES.QUEUE);
      act(() => useEditorStore.getState().setSubWorkflowOnFail("continue"));
      await update();
      expect(findMessage(MESSAGE_TYPES.UPDATE_PROMPT)).not.toHaveProperty(
        "inlineCopy"
      );
    });

    it("sends a clear when the step is saved as a File step", async () => {
      selectInline(FINAL_STEP_PHASES.QUEUE);
      act(() => {
        const store = useEditorStore.getState();
        store.setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.FILE);
        store.setSubWorkflowPath("workflows/checks.ctrlyoke.yaml");
      });
      await update();
      expect(findMessage(MESSAGE_TYPES.UPDATE_PROMPT)).toMatchObject({
        inlineCopy: { action: INLINE_COPY_PROVENANCE_ACTIONS.CLEAR },
      });
    });
  });

  describe("the copy source a new workflow step carries (I6)", () => {
    const copied = {
      action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
      source: {
        kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
        workflowKey: "source-1" as WorkflowKey,
      },
    } as const;

    function startInlineStep() {
      const store = useEditorStore.getState();
      store.setStepType(STEP_TYPES.WORKFLOW);
      act(() =>
        store.setSubWorkflowInlineDefinition(
          { steps: [{ prompt: "copied" }] } as never,
          copied
        )
      );
      render(<StepEditor />);
    }

    async function press(name: string) {
      await userEvent.setup().click(screen.getByRole("button", { name }));
    }

    it("sends a confirmed copy's source with Append", async () => {
      startInlineStep();
      await press("Append");
      expect(findMessage(MESSAGE_TYPES.EXECUTE_PROMPT)).toMatchObject({
        action: ACTION_TYPES.QUEUE,
        inlineCopy: copied,
      });
    });

    it("sends it with a run action too", async () => {
      startInlineStep();
      await press("Run");
      expect(findMessage(MESSAGE_TYPES.EXECUTE_PROMPT)).toHaveProperty(
        "inlineCopy",
        copied
      );
    });

    it("sends none for an inline definition that was not copied", async () => {
      useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
      act(() =>
        useEditorStore.getState().setSubWorkflowInlineDefinition({
          steps: [{ prompt: "written here" }],
        } as never)
      );
      render(<StepEditor />);
      await press("Append");
      expect(findMessage(MESSAGE_TYPES.EXECUTE_PROMPT)).not.toHaveProperty(
        "inlineCopy"
      );
    });

    it("sends none once the copy was switched away to a file path", async () => {
      startInlineStep();
      act(() => {
        const store = useEditorStore.getState();
        store.setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.FILE);
        store.setSubWorkflowPath("workflows/checks.ctrlyoke.yaml");
      });
      await press("Append");
      expect(findMessage(MESSAGE_TYPES.EXECUTE_PROMPT)).not.toHaveProperty(
        "inlineCopy"
      );
    });
  });

  it("saves a legacy single-step inline definition unchanged and offers its projection", async () => {
    const definition = {
      type: STEP_TYPES.SCRIPT,
      script: "npm test",
      worktree: { mode: "managed" as const },
    };
    const step = {
      type: STEP_TYPES.WORKFLOW,
      workflow: definition,
      _runtime: { stepId: "p1" },
    };
    useWorkflowStore.getState().setPrompts([step] as never);
    useEditorStore
      .getState()
      .selectPrompt({ kind: FINAL_STEP_PHASES.QUEUE, index: 0 }, step as never);
    render(<StepEditor />);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /Edit inline workflow/ }));
    expect(findMessage(MESSAGE_TYPES.OPEN_INLINE_PROJECTION)).toMatchObject({
      segment: "p1",
    });
    act(() => useEditorStore.getState().setPromptName("Renamed"));
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Update" }));

    expect(findMessage(MESSAGE_TYPES.UPDATE_PROMPT)).toMatchObject({
      text: "npm test",
      promptName: "Renamed",
      properties: { type: STEP_TYPES.WORKFLOW, workflow: definition },
    });
  });

  it("cannot queue a new inline step before its inline workflow has a definition", () => {
    act(() => {
      const store = useEditorStore.getState();
      store.setStepType(STEP_TYPES.WORKFLOW);
      store.setSubWorkflowForm("inline");
    });
    render(<StepEditor />);

    expect(screen.getByRole("button", { name: /^Append/ })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "New inline workflow" })
    ).toBeEnabled();
  });

  it("asks the extension for the native picker from Browse in the panel", async () => {
    useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
    render(<StepEditor />);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Browse…" }));

    expect(findMessage(MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE)).toEqual({
      type: MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE,
      targetKey: EDITOR_TARGET_KINDS.NEW_PROMPT,
    });
  });
});

describe("StepEditor — composer in a joined child's run-mode frame", () => {
  const BASE = runViewAddress("wf-1", "run-1");
  const FRAME_ADDRESS = inlineViewAddress(BASE, ["step-a"], [{ attempt: 1 }]);
  const rootRun = (executionState: ExecutionState): WorkflowSummary => ({
    id: "root-instance",
    workflowKey: BASE.workflowKey,
    runRef: BASE.runRef,
    workflowName: "Root",
    filePath: "workflow.ctrlyoke.json",
    executionState,
    currentStep: 1,
    totalSteps: 2,
  });

  function openJoinedChildFrame(
    root: ExecutionState | null,
    childState: ExecutionState
  ) {
    useUiStore.setState({
      displayedViewAddress: FRAME_ADDRESS,
      displayedDefinitionRevision: 4,
      displayedDescriptorRevision: 9,
      inlineProjectionBase: BASE,
      inlineProjectionReadOnly: null,
      loadedWorkflows: root ? [rootRun(root)] : [],
      inlineFrames: [
        {
          depth: 1,
          address: FRAME_ADDRESS,
          committed: true,
          label: "Verify",
          summary: "Inline workflow",
          mode: "run",
        },
      ],
    });
    useWorkflowStore.setState({
      steps: [
        { prompt: "ran", status: STEP_STATUS.COMPLETED },
        { prompt: "later", status: STEP_STATUS.PENDING },
      ],
      currentStep: 1,
      executionState: childState,
    });
    useEditorStore.getState().setPromptText("follow-up");
  }

  afterEach(() => {
    useUiStore.setState({
      inlineFrames: [],
      inlineProjectionBase: null,
      inlineProjectionReadOnly: null,
      loadedWorkflows: [],
    });
  });

  it("with the root idle, Queue and Run both append to the frame's INLINE address", async () => {
    const user = userEvent.setup();
    openJoinedChildFrame(null, EXECUTION_STATES.STOPPED);
    render(<StepEditor />);

    expect(screen.getByRole("button", { name: "Append" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
    // Steering, parallel and new-workflow runs act on the bound parent.
    expect(
      screen.queryByRole("button", { name: "More options" })
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Append" }));
    expect(findExecutePromptMessage()).toMatchObject({
      text: "follow-up",
      action: ACTION_TYPES.QUEUE,
      mutation: { address: FRAME_ADDRESS },
    });

    postMessageSpy.mockClear();
    useEditorStore.getState().setPromptText("run it");
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(findExecutePromptMessage()).toMatchObject({
      text: "run it",
      mutation: { address: FRAME_ADDRESS },
    });
    expect(findExecutePromptMessage()?.action).not.toBe(ACTION_TYPES.QUEUE);
  });

  it("while the root executes, Run is disabled with the running-run tooltip and Queue stays open", async () => {
    const user = userEvent.setup();
    openJoinedChildFrame(EXECUTION_STATES.RUNNING, EXECUTION_STATES.COMPLETED);
    render(<StepEditor />);

    const run = screen.getByRole("button", { name: "Run" });
    expect(run).toBeDisabled();
    expect(run).toHaveAttribute(
      "title",
      `Execution is active for ${INLINE_PROJECTION_UI_TEXT.ROOT_RUN_TARGET}`
    );
    expect(
      screen.queryByRole("button", { name: "More options" })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Append" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Append" }));
    expect(findExecutePromptMessage()).toMatchObject({
      action: ACTION_TYPES.QUEUE,
    });
  });

  it("a root run in another process also disables Run", () => {
    openJoinedChildFrame(EXECUTION_STATES.PAUSED, EXECUTION_STATES.COMPLETED);
    useUiStore.setState({
      loadedWorkflows: [
        {
          ...rootRun(EXECUTION_STATES.PAUSED),
          externalOwner: { runner: "cli" },
        } as WorkflowSummary,
      ],
    });
    render(<StepEditor />);
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  });

  it("while the child itself runs, Run follows the top-level rule for a running run", async () => {
    const user = userEvent.setup();
    openJoinedChildFrame(null, EXECUTION_STATES.RUNNING);
    render(<StepEditor />);

    expect(screen.getByRole("button", { name: "Append" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(findExecutePromptMessage()).toMatchObject({
      action: ACTION_TYPES.RUN_NEXT,
      mutation: { address: FRAME_ADDRESS },
    });
  });

  it("keeps Run out of a definition-mode frame", () => {
    openJoinedChildFrame(null, EXECUTION_STATES.IDLE);
    useUiStore.setState({
      inlineFrames: [
        {
          depth: 1,
          address: FRAME_ADDRESS,
          committed: true,
          label: "Verify",
          summary: "Inline workflow",
          mode: "definition",
        },
      ],
    });
    render(<StepEditor />);
    expect(
      screen.queryByRole("button", { name: "Run" })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Append" })).toBeEnabled();
  });
});

describe("empty selected step placeholders", () => {
  it.each([
    [false, "Drop files to reference them (hold Shift in the VS Code panel)."],
    [true, "Drop files to reference them."],
  ])(
    "uses the correct file drop hint for standalone=%s",
    (isStandalone, hint) => {
      expect(EDITOR_PLACEHOLDER_TEXT.DROP_FILES_HINT(isStandalone)).toBe(hint);
      expect(EDITOR_PLACEHOLDER_TEXT.DEFAULT(isStandalone)).toContain(hint);
      expect(EDITOR_PLACEHOLDER_TEXT.FINAL_PROMPT(isStandalone)).toContain(
        hint
      );
    }
  );

  it.each([
    [{ prompt: "" }, "Write a prompt…"],
    [{ type: "script", script: "" }, "Enter a command…"],
  ])(
    "shows a placeholder without writing it to the step",
    async (step, placeholder) => {
      useWorkflowStore.getState().setPrompts([step] as never);
      useEditorStore.getState().selectPrompt(0, step as never);
      const { container } = render(<StepEditor />);
      await waitFor(() =>
        expect(
          container.textContent?.includes(placeholder) ||
            container.querySelector(`[placeholder="${placeholder}"]`)
        ).toBeTruthy()
      );
      if ("type" in step && step.type === "script") {
        expect(
          container.querySelector(".cm-placeholder")?.textContent
        ).not.toContain("Drop files to reference them");
      }
      expect(useWorkflowStore.getState().steps[0]).toEqual(step);
    }
  );

  it("keeps the final step's loop-back hint as its placeholder", async () => {
    const step = { prompt: "" };
    useWorkflowStore.getState().setFinalStep(step as never);
    useEditorStore.getState().selectFinalStep(step as never);
    const { container } = render(<StepEditor />);
    await waitFor(() =>
      expect(container.textContent).toContain("The Final Step runs after")
    );
    expect(container.textContent).not.toContain("Write a prompt…");
  });
});
