import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { UndoRedoControl } from "@components/shared/UndoRedoControl";
import { createMessageHandlers } from "@messaging/inboundMessageRouter";
import { WorkflowPropertiesPanel } from "@components/layout/WorkflowPropertiesPanel";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useSecretRegistryStore } from "@store/secretRegistryStore";
import { DRAWER_PAGES } from "@/types/drawerPages";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_PROJECTION_UI_TEXT,
  MESSAGE_TYPES,
  WORKFLOW_PROPERTY_KEYS,
  FILE_WORKFLOW_TEXT,
} from "@root/types/DashboardConstants";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";

const postMessage = vi.fn();

function frame(depth: number, label: string): InlineProjectionViewFrame {
  return { depth, address: null, committed: true, label, summary: label };
}

function openProjection(frames: InlineProjectionViewFrame[]): void {
  useUiStore.setState({ inlineFrames: frames });
}

function resetStores(): void {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useEditorStore.getState().resetEditor();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    settingsCollapsed: false,
    workflowPropertiesActivePage: DRAWER_PAGES.HARNESS,
  });
  useSecretRegistryStore.getState().resetSecretRegistry();
}

function lastPropertiesUpdate(): Record<string, unknown> | undefined {
  const updates = postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter(
      (message) => message.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES
    );
  return updates[updates.length - 1];
}

describe("WorkflowPropertiesPanel inside an inline workflow", () => {
  beforeAll(() => {
    if (!Range.prototype.getClientRects) {
      Object.defineProperty(Range.prototype, "getClientRects", {
        configurable: true,
        value: () => [],
      });
    }
  });

  beforeEach(() => {
    resetStores();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
  });

  afterEach(cleanup);

  it("edits settings in a joined run frame and leaves its name and worktree locked", () => {
    openProjection([
      { ...frame(1, "Started child"), mode: INLINE_FRAME_MODES.RUN },
    ]);
    useSettingsStore.getState().setWorkflowProperties({ model: "opus" });

    render(<WorkflowPropertiesPanel />);

    expect(screen.getByText("Started child")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Worktree/ })).toBeDisabled();
    expect(
      screen.getAllByText("Can't change after the sub-workflow starts")
    ).toHaveLength(2);
    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to defaults" })
    );
    expect(lastPropertiesUpdate()?.clearedProperties).toContain("model");
    expect(lastPropertiesUpdate()?.clearedProperties).not.toContain("worktree");
  });

  it("uses the committed authored inverse for undo and redo", () => {
    openProjection([
      { ...frame(1, "Started child"), mode: INLINE_FRAME_MODES.RUN },
    ]);
    useSettingsStore.getState().setInheritedWorkflowProperties({
      model: { value: "parent-model", fromDepth: 0 },
    });
    useSettingsStore.getState().setWorkflowProperties({ model: "child-model" });
    render(<UndoRedoControl isRunning={false} isPaused={false} />);
    const updateProperties =
      createMessageHandlers(false)[MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE];

    act(() =>
      updateProperties({
        workflowProperties: { model: "child-model" },
        previousWorkflowProperties: {},
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.UNDO_REDO_SYNC,
        clearedWorkflowProperties: expect.arrayContaining(["model"]),
      })
    );
    expect(
      useSettingsStore.getState().workflowProperties.model
    ).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.UNDO_REDO_SYNC,
        workflowProperties: expect.objectContaining({ model: "child-model" }),
      })
    );
  });

  it("keeps a read-only run frame disabled", () => {
    openProjection([
      { ...frame(1, "Started child"), mode: INLINE_FRAME_MODES.RUN },
    ]);
    useUiStore.setState({
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
        message: "started",
      },
    });

    const { container } = render(<WorkflowPropertiesPanel />);

    // Disabled, but not inert: its text must stay selectable.
    expect(container.querySelector("[inert]")).toBeNull();
    expect(container.querySelector(".pointer-events-none")).toBeNull();
    expect(container.querySelector("fieldset")).toBeDisabled();
    expect(container.querySelector("#settings-harness")).toBeDisabled();
    for (const editor of container.querySelectorAll(".cm-content")) {
      expect(editor).toHaveAttribute("contenteditable", "false");
    }
    expect(
      screen.queryByRole("button", { name: "Reset all to defaults" })
    ).not.toBeInTheDocument();
  });

  it("shows the step presets read-only in a joined run frame, with a reason", () => {
    useUiStore.setState({
      workflowPropertiesActivePage: DRAWER_PAGES.DEFINITIONS,
    });
    openProjection([
      { ...frame(1, "Started child"), mode: INLINE_FRAME_MODES.RUN },
    ]);
    useSettingsStore.getState().setWorkflowProperties({
      stepPresets: { fix: { step: { prompt: "Fix it" } } },
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("button", { name: /^Step presets/ }));

    expect(
      screen.getByText(
        "Step presets can't be changed while a sub-workflow runs."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Remove unused" })
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("workflow-step-presets-add")).toBeNull();
  });

  it("keeps a started file child's trusted roots read-only with a reason", () => {
    useUiStore.setState({
      workflowPropertiesActivePage: DRAWER_PAGES.PERMISSIONS,
    });
    openProjection([
      {
        ...frame(1, "File child"),
        mode: INLINE_FRAME_MODES.RUN,
        fileChild: true,
      },
    ]);
    useSettingsStore
      .getState()
      .setWorkflowProperties({ trustedExternalRoots: ["/file/root"] });

    render(<WorkflowPropertiesPanel />);

    const roots = screen.getByTestId("inline-trusted-roots");
    expect(roots).toHaveTextContent("/file/root");
    expect(roots).toHaveTextContent(
      "Can't change after the sub-workflow starts"
    );
    expect(
      screen.queryByRole("button", { name: "Trusted External Roots" })
    ).not.toBeInTheDocument();
  });

  it("labels an unset value with the parent it comes from", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({
      harness: { value: "claude-cli", fromDepth: 0 },
    });

    render(<WorkflowPropertiesPanel />);

    expect(screen.getByTestId("inherited-source-harness")).toHaveTextContent(
      INLINE_PROJECTION_UI_TEXT.INHERITED_FROM_PARENT
    );
  });

  it("names the ancestor level that supplies a value two levels up", () => {
    openProjection([frame(1, "Step 2"), frame(2, "Step 3")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({
      harness: { value: "claude-cli", fromDepth: 0 },
      model: { value: "sonnet", fromDepth: 1 },
    });

    render(<WorkflowPropertiesPanel />);

    expect(screen.getByTestId("inherited-source-harness")).toHaveTextContent(
      "from Parent"
    );
    // Level 1 is the immediate parent of the innermost frame.
    expect(screen.getByTestId("inherited-source-model")).toHaveTextContent(
      INLINE_PROJECTION_UI_TEXT.INHERITED_FROM_PARENT
    );
  });

  it("says 'from settings' when no ancestor supplies the key", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({});

    render(<WorkflowPropertiesPanel />);

    expect(screen.getByTestId("inherited-source-harness")).toHaveTextContent(
      INLINE_PROJECTION_UI_TEXT.INHERITED_FROM_SETTINGS
    );
  });

  it("compares an own value with the inherited one, not with settings", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({
      harness: { value: "claude-cli", fromDepth: 0 },
      model: { value: "sonnet", fromDepth: 0 },
    });
    useSettingsStore.getState().setWorkflowProperties({
      harness: "claude-cli", // the same as inherited: nothing to flag
      model: "opus", // differs from inherited
    });

    render(<WorkflowPropertiesPanel />);

    expect(
      screen.queryByTestId("inherited-source-harness")
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("inherited-source-model")).toHaveTextContent(
      "overrides parent"
    );
  });

  it("offers no Set as Default (the host refuses it) and shows no source note outside a projection", () => {
    useSettingsStore.getState().setWorkflowProperties({ model: "opus" });
    const { unmount } = render(<WorkflowPropertiesPanel />);
    expect(screen.getByText("Set as Default")).toBeInTheDocument();
    expect(
      screen.queryByTestId("inherited-source-model")
    ).not.toBeInTheDocument();
    unmount();

    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({});
    render(<WorkflowPropertiesPanel />);
    expect(screen.queryByText("Set as Default")).not.toBeInTheDocument();
  });

  it("reads 'Parent's checkout' for an omitted worktree", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({});

    render(<WorkflowPropertiesPanel />);

    expect(
      screen.getAllByText(INLINE_PROJECTION_UI_TEXT.PARENT_CHECKOUT).length
    ).toBeGreaterThan(0);
  });

  it("shows a file definition frame's own trusted roots read-only", () => {
    useUiStore.setState({
      workflowPropertiesActivePage: DRAWER_PAGES.PERMISSIONS,
    });
    openProjection([
      {
        ...frame(1, "File child"),
        fileChild: true,

        sourcePath: "child.yaml",
      },
    ]);
    useSettingsStore.getState().setInheritedWorkflowProperties({
      trustedExternalRoots: { value: ["/parent/root"], fromDepth: 0 },
    });
    useSettingsStore
      .getState()
      .setWorkflowProperties({ trustedExternalRoots: ["/file/root"] });
    render(<WorkflowPropertiesPanel />);
    const roots = screen.getByTestId("inline-trusted-roots");
    expect(roots).toHaveTextContent("/file/root");
    expect(roots).not.toHaveTextContent("/parent/root");
    expect(roots).toHaveTextContent(FILE_WORKFLOW_TEXT.TRUSTED_ROOTS);
    expect(
      screen.queryByRole("button", { name: "Trusted External Roots" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "Trusted External Roots" })
    ).not.toBeInTheDocument();
  });

  it("shows trusted external roots as the parent's set, read-only", () => {
    useUiStore.setState({
      workflowPropertiesActivePage: DRAWER_PAGES.PERMISSIONS,
    });
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({
      trustedExternalRoots: { value: ["/parent/root"], fromDepth: 0 },
    });
    useSettingsStore
      .getState()
      .setWorkflowProperties({ trustedExternalRoots: ["/own/root"] });

    render(<WorkflowPropertiesPanel />);

    const roots = screen.getByTestId("inline-trusted-roots");
    expect(roots).toHaveTextContent("/parent/root");
    expect(roots).not.toHaveTextContent("/own/root");
    expect(roots).toHaveTextContent(
      INLINE_PROJECTION_UI_TEXT.TRUSTED_ROOTS_PARENT_NOTE
    );
    expect(
      screen.queryByRole("combobox", { name: "Trusted External Roots" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Trusted External Roots" })
    ).not.toBeInTheDocument();
  });

  it("shows no roots for a parent that disabled external roots", () => {
    useUiStore.setState({
      workflowPropertiesActivePage: DRAWER_PAGES.PERMISSIONS,
    });
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({
      trustedExternalRoots: { value: null, fromDepth: 0 },
    });

    render(<WorkflowPropertiesPanel />);

    expect(screen.getByTestId("inline-trusted-roots")).toHaveTextContent(
      "None"
    );
  });

  it("clears a variable placeholder by key, never writing the inherited value", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({
      harness: { value: "claude-cli", fromDepth: 0 },
    });
    useSettingsStore.getState().setWorkflowProperties({
      harness: "{{h}}",
      vars: { h: "codex-cli" },
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("button", { name: /^Clear \{\{h\}\}/ }));

    const update = lastPropertiesUpdate();
    expect(update?.clearedProperties).toEqual(["harness"]);
    expect(update?.properties).not.toHaveProperty("harness", "claude-cli");
    expect(
      useSettingsStore.getState().workflowProperties.harness
    ).toBeUndefined();
  });

  it("keeps referenced inline presets without seeding defaults", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore
      .getState()
      .updateGlobalSetting("defaultConditions", ["committed"]);
    useSettingsStore.getState().setWorkflowProperties({
      endCondition: { use: "verify" },
      conditions: {
        verify: { usedAs: "endCondition", script: "edited" },
        unused: { usedAs: "endCondition", script: "unused" },
      },
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to defaults" })
    );
    expect(useSettingsStore.getState().workflowProperties.conditions).toEqual({
      verify: { usedAs: "endCondition", script: "edited" },
    });
  });

  it("toggles library presets in an inline projection's own conditions", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().updateGlobalSetting("conditionPresets", {
      lib: { usedAs: "endCondition", script: "lib" },
    });
    useSettingsStore.getState().setWorkflowProperties({
      conditions: { own: { usedAs: "endCondition", script: "own" } },
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
    fireEvent.click(
      screen.getByRole("button", { name: /Condition presets \(1\)/i })
    );
    expect(screen.getByText("Workflow only")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Include lib in this workflow"));
    expect(
      Object.keys(
        useSettingsStore.getState().workflowProperties.conditions ?? {}
      )
    ).toEqual(["own", "lib"]);
    expect(
      screen.queryByLabelText("Include own in this workflow")
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete preset own" }));
    expect(
      Object.keys(
        useSettingsStore.getState().workflowProperties.conditions ?? {}
      )
    ).toEqual(["lib"]);
  });

  it("resets a differing preset within the inline workflow", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setWorkflowProperties({
      conditions: { committed: { usedAs: "endCondition", script: "edited" } },
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
    fireEvent.click(screen.getByRole("button", { name: /Condition presets/ }));
    fireEvent.click(
      within(
        screen.getByText("Differs from built-in").parentElement!
      ).getByRole("button", { name: "Reset" })
    );
    expect(
      useSettingsStore.getState().workflowProperties.conditions?.committed
        .script
    ).toBe("git status --porcelain 2>&1");
    expect(lastPropertiesUpdate()).toMatchObject({
      type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES,
    });
  });

  it("does not create an empty conditions key on reset", () => {
    openProjection([frame(1, "Step 2")]);
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to defaults" })
    );
    expect(lastPropertiesUpdate()?.clearedProperties).toContain("conditions");
    expect(
      useSettingsStore.getState().workflowProperties.conditions
    ).toBeUndefined();
  });

  it("clears inline overrides and unreferenced condition presets", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({
      harness: { value: "claude-cli", fromDepth: 0 },
    });
    useSettingsStore.getState().setWorkflowProperties({
      harness: "codex-cli",
      model: "opus",
      conditions: { verify: { usedAs: "endCondition", script: "true" } },
      worktreePresets: { lane: { mode: "managed" } },
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to defaults" })
    );

    const update = lastPropertiesUpdate();
    expect(update?.clearedProperties).toEqual(
      WORKFLOW_PROPERTY_KEYS.filter(
        (key) => key !== "conditions" && key !== "worktreePresets"
      )
    );
    expect(useSettingsStore.getState().workflowProperties.conditions).toEqual(
      {}
    );
    expect(
      useSettingsStore.getState().workflowProperties.worktreePresets
    ).toEqual({});
    expect(
      Object.values({
        ...(update?.properties as Record<string, unknown>),
        conditions: undefined,
        worktreePresets: undefined,
      }).every((value) => value === undefined)
    ).toBe(true);
    expect(useSettingsStore.getState().workflowProperties.harness).toBe(
      undefined
    );
  });

  it("keeps worktree presets nested inline children reference and seeds nothing", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore
      .getState()
      .updateGlobalSetting("defaultWorktreePresets", ["isolated"]);
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.yaml",
      workflowName: "Inline",
      steps: [
        {
          type: "workflow",
          workflow: { worktree: { use: "lane" }, steps: [{ prompt: "x" }] },
        },
      ],
    } as never);
    useSettingsStore.getState().setWorkflowProperties({
      worktreePresets: {
        lane: { mode: "managed", merge: true },
        unused: { mode: "managed" },
      },
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to defaults" })
    );
    expect(
      useSettingsStore.getState().workflowProperties.worktreePresets
    ).toEqual({ lane: { mode: "managed", merge: true } });
  });

  it("still writes the settings defaults on Reset all outside a projection", () => {
    useSettingsStore.getState().setWorkflowProperties({ model: "opus" });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to defaults" })
    );

    const cleared = lastPropertiesUpdate()?.clearedProperties as string[];
    expect(cleared).not.toContain("harness");
  });

  it("locks the property controls while the projection is read-only", () => {
    openProjection([frame(1, "Step 2")]);
    useUiStore.setState({
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
        message: "started",
      },
    });
    useSettingsStore.getState().setInheritedWorkflowProperties({});

    const { container } = render(<WorkflowPropertiesPanel />);
    expect(container.querySelector("fieldset")).toBeDisabled();
  });

  it("stays editable while the projection is not read-only", () => {
    openProjection([frame(1, "Step 2")]);
    useSettingsStore.getState().setInheritedWorkflowProperties({});

    const { container } = render(<WorkflowPropertiesPanel />);
    expect(container.querySelector(".pointer-events-none")).toBeNull();
  });
});
