import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorFooter } from "@components/editor/EditorFooter";
import { useEditorStore } from "@store/editorStore";
import { STEP_TYPES } from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import type {
  RunDispatchTarget,
  SteerDispatchTarget,
} from "@hooks/useRunDispatchTargets";

const layout = vi.hoisted(() => ({ medium: false, small: false }));

vi.mock("../../../hooks/useElementNarrow", () => ({
  useElementNarrow: (threshold: number) => [
    vi.fn(),
    threshold === 768 ? layout.medium : layout.small,
  ],
}));

vi.mock("@components/editor/HarnessQuickPicker", () => ({
  HarnessQuickPicker: () => null,
}));
vi.mock("@components/editor/ModelQuickPicker", () => ({
  ModelQuickPicker: () => null,
}));
vi.mock("@components/editor/AgentQuickPicker", () => ({
  AgentQuickPicker: () => <span data-testid="agent-picker" />,
}));
vi.mock("@components/editor/SkillsQuickPicker", () => ({
  SkillsQuickPicker: () => <span data-testid="skills-picker" />,
}));
vi.mock("@components/editor/PermissionsQuickPicker", () => ({
  PermissionsQuickPicker: () => <span data-testid="permissions-picker" />,
}));
vi.mock("@components/editor/ContextQuickPicker", () => ({
  ContextQuickPicker: () => <span data-testid="context-picker" />,
}));
vi.mock("@components/shared/DrawerTabBar", () => ({
  DrawerTabBar: () => null,
}));

const defaultProps: React.ComponentProps<typeof EditorFooter> = {
  isEditMode: false,
  isPromptCompleted: false,
  isPromptBeingSent: false,
  hasContent: true,
  hasPendingPrompts: false,
  runButtonText: "Run",
  runButtonTooltip: "Run this prompt",
  queueButtonTooltip: "Append this prompt",
  onRun: vi.fn(),
  onRunInParallel: vi.fn(),
  onRunInNewWorkflow: vi.fn(),
  onSendSteerMessage: vi.fn(),
  runInParallelTarget: {
    enabled: false,
    disabledReason: "No step is running",
    title: "No step is running",
  } satisfies RunDispatchTarget,
  newWorkflowTarget: {
    enabled: true,
    title: "Starts a separate workflow with default settings and this prompt",
  } satisfies RunDispatchTarget,
  steerTargets: [
    {
      label: "Send Steer Message",
      enabled: false,
      disabledReason: "No live harness session for this workflow",
      title: "No live harness session for this workflow",
    },
  ] satisfies SteerDispatchTarget[],
  onQueue: vi.fn(),
  onUpdate: vi.fn(),
  onCancel: vi.fn(),
  onToggleProperties: vi.fn(),
  propertiesOpen: false,
  drawerActivePage: "harness",
  onDrawerTabChange: vi.fn(),
  drawerHarnessId: "codex-cli",
};

beforeEach(() => {
  layout.medium = false;
  layout.small = false;
  useEditorStore.setState({ stepType: STEP_TYPES.PROMPT });
  vi.clearAllMocks();
});

function renderFooter(
  props: Partial<React.ComponentProps<typeof EditorFooter>> = {}
) {
  return render(<EditorFooter {...defaultProps} {...props} />);
}

describe("EditorFooter quick pickers", () => {
  it.each([
    ["wide", false, false],
    ["medium", true, false],
  ])("shows all six pickers at %s width", (_label, medium, small) => {
    layout.medium = medium;
    layout.small = small;
    renderFooter();

    for (const id of [
      "agent-picker",
      "skills-picker",
      "permissions-picker",
      "context-picker",
    ]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
  });

  it("drops Agent and Skills, not Permissions and Resume Session, at small width", () => {
    layout.medium = true;
    layout.small = true;
    renderFooter();

    expect(screen.queryByTestId("agent-picker")).toBeNull();
    expect(screen.queryByTestId("skills-picker")).toBeNull();
    expect(screen.getByTestId("permissions-picker")).toBeInTheDocument();
    expect(screen.getByTestId("context-picker")).toBeInTheDocument();
  });
});

describe("EditorFooter run menu", () => {
  it("keeps the menu items in order and shows disabled reasons", async () => {
    const user = userEvent.setup();
    renderFooter();

    await user.click(screen.getByRole("button", { name: "More options" }));

    expect(
      screen.getAllByRole("option").map((option) => option.textContent)
    ).toEqual([
      "Send Steer MessageAlt+",
      "Run in ParallelAlt++",
      "Run in New WorkflowCtrl+Alt++",
    ]);
    // Shift and Enter are drawn as icons; every item, disabled or not,
    // carries its full shortcut.
    expect(
      screen
        .getAllByRole("option")
        .map((option) => option.getAttribute("aria-keyshortcuts"))
    ).toEqual(["Alt+Enter", "Alt+Shift+Enter", "Ctrl+Alt+Shift+Enter"]);
    expect(
      screen.getByRole("option", { name: "Send Steer Message" })
    ).toBeDisabled();
    expect(
      screen.getByRole("option", { name: "Run in Parallel" })
    ).toBeDisabled();
    expect(
      screen.getByRole("option", { name: "Send Steer Message" })
    ).toHaveAttribute("title", "No live harness session for this workflow");
    expect(
      screen.getByRole("option", { name: "Run in Parallel" })
    ).toHaveAttribute("title", "No step is running");
    expect(
      screen.getByRole("option", { name: "Run in New Workflow" })
    ).toHaveAttribute(
      "title",
      "Starts a separate workflow with default settings and this prompt"
    );
  });

  it.each([
    "No step is running",
    "The final step can't run in parallel",
    "Parallel width is 1 — raise `queue.maxParallelSteps`",
    "Workflow is pausing",
  ])("shows the parallel disabled reason: %s", async (reason) => {
    const user = userEvent.setup();
    renderFooter({
      runInParallelTarget: {
        enabled: false,
        disabledReason: reason,
        title: reason,
      },
    });

    await user.click(screen.getByRole("button", { name: "More options" }));

    const parallel = screen.getByRole("option", { name: "Run in Parallel" });
    expect(parallel).toBeDisabled();
    expect(parallel).toHaveAttribute("title", reason);
  });

  it("keeps Run in Parallel enabled when the worker pool is saturated", async () => {
    const user = userEvent.setup();
    renderFooter({
      runInParallelTarget: {
        enabled: true,
        title: "Runs beside step 3; prior context resolves from before step 3",
      },
    });

    await user.click(screen.getByRole("button", { name: "More options" }));

    const parallel = screen.getByRole("option", { name: "Run in Parallel" });
    expect(parallel).toBeEnabled();
    expect(parallel).toHaveAttribute(
      "title",
      "Runs beside step 3; prior context resolves from before step 3"
    );
    await user.click(parallel);
    expect(defaultProps.onRunInParallel).toHaveBeenCalledTimes(1);
  });

  it("enables steer with its target tooltip and fires the callback", async () => {
    const user = userEvent.setup();
    renderFooter({
      steerTargets: [
        {
          label: "Send Steer Message",
          sessionId: "session-3",
          enabled: true,
          title:
            "Sends to the live Codex session (step 3). Prompt overrides are ignored.",
        },
      ],
    });

    await user.click(screen.getByRole("button", { name: "More options" }));

    const steer = screen.getByRole("option", { name: "Send Steer Message" });
    expect(steer).toBeEnabled();
    expect(steer).toHaveAttribute(
      "title",
      "Sends to the live Codex session (step 3). Prompt overrides are ignored."
    );
    expect(steer).toHaveAttribute("aria-keyshortcuts", "Alt+Enter");
    expect(steer.querySelector("kbd .codicon-newline")).not.toBeNull();
    await user.click(steer);
    expect(defaultProps.onSendSteerMessage).toHaveBeenCalledTimes(1);
    expect(defaultProps.onSendSteerMessage).toHaveBeenCalledWith("session-3");
  });

  it("opens the menu with focus on its button when asked to", async () => {
    const props = {
      steerTargets: [
        {
          label: "Steer Step 2 · Claude Code",
          sessionId: "control-2",
          enabled: true,
          title: "Sends to step 2",
        },
        {
          label: "Steer Step 3 · Codex",
          sessionId: "control-3",
          enabled: true,
          title: "Sends to step 3",
        },
      ],
    };
    const { rerender } = renderFooter({ ...props, runMenuOpenRequest: 0 });
    expect(screen.queryByRole("listbox")).toBeNull();

    rerender(
      <EditorFooter {...defaultProps} {...props} runMenuOpenRequest={1} />
    );

    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More options" })).toHaveFocus();
    // Several destinations: Alt+Enter opened the menu, so no steer item claims it.
    for (const option of screen.getAllByRole("option", { name: /^Steer/ })) {
      expect(option).not.toHaveAttribute("aria-keyshortcuts");
    }
  });

  it("lists one steer item per destination before Run in Parallel", async () => {
    const user = userEvent.setup();
    renderFooter({
      steerTargets: [
        {
          label: "Steer Step 2 · Claude Code",
          sessionId: "control-2",
          enabled: true,
          title: "Sends to step 2",
        },
        {
          label: "Steer Step 3 · Qwen Code (after turn)",
          sessionId: "control-3",
          enabled: true,
          title: "Queues for step 3",
        },
      ],
    });

    await user.click(screen.getByRole("button", { name: "More options" }));

    expect(
      screen.getAllByRole("option").map((option) => option.textContent)
    ).toEqual([
      "Steer Step 2 · Claude Code",
      "Steer Step 3 · Qwen Code (after turn)",
      "Run in ParallelAlt++",
      "Run in New WorkflowCtrl+Alt++",
    ]);
    await user.click(
      screen.getByRole("option", {
        name: "Steer Step 3 · Qwen Code (after turn)",
      })
    );
    expect(defaultProps.onSendSteerMessage).toHaveBeenCalledWith("control-3");
  });

  it("does not offer Interrupt Turn in the send menu", async () => {
    const user = userEvent.setup();
    renderFooter();

    await user.click(screen.getByRole("button", { name: "More options" }));

    expect(
      screen.queryByRole("option", { name: "Interrupt Turn" })
    ).not.toBeInTheDocument();
  });

  it.each([
    ["with content", true, false, true],
    ["without content", false, false, false],
    ["in external mode", true, true, false],
  ])(
    "enables Run in New Workflow %s exactly when Run is enabled",
    async (_label, hasContent, externallyManaged, enabled) => {
      const user = userEvent.setup();
      renderFooter({ hasContent, isExternallyManaged: externallyManaged });

      const run = document.querySelector<HTMLButtonElement>(".btn-editor-run");
      const moreOptions = screen.getByRole("button", { name: "More options" });
      // The dropdown trigger shares Run's disabled state — a disabled Run
      // button must not leave its menu reachable.
      expect(run).toHaveProperty("disabled", !enabled);
      expect(moreOptions).toHaveProperty("disabled", !enabled);

      if (enabled) {
        await user.click(moreOptions);
        expect(
          screen.getByRole("option", { name: "Run in New Workflow" })
        ).toBeEnabled();
      }
    }
  );

  it.each([
    ["wide", false],
    ["medium", true],
  ])(
    "keeps the primary Run action and accessible name at %s width",
    async (_label, medium) => {
      const user = userEvent.setup();
      layout.medium = medium;
      renderFooter();

      const run = screen.getByRole("button", { name: "Run" });
      await user.click(run);

      expect(defaultProps.onRun).toHaveBeenCalledTimes(1);
      expect(run).toHaveClass("btn-editor-run");
    }
  );

  it("renders the run menu as a portaled drop-up", async () => {
    const user = userEvent.setup();
    const { container } = renderFooter();
    await user.click(screen.getByRole("button", { name: "More options" }));

    const menu = await screen.findByRole("listbox");
    expect(container).not.toContainElement(menu);
    expect(menu.style.bottom).not.toBe("");
  });

  it("supports keyboard navigation into the enabled menu action", async () => {
    const user = userEvent.setup();
    renderFooter();

    const trigger = screen.getByRole("button", { name: "More options" });
    trigger.focus();
    await user.keyboard("{Enter}");
    await user.keyboard("{ArrowDown}");

    expect(
      screen.getByRole("option", { name: "Run in New Workflow" })
    ).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");
    expect(defaultProps.onRunInNewWorkflow).toHaveBeenCalledTimes(1);
  });
});

describe("EditorFooter inside an inline workflow", () => {
  afterEach(() => {
    useUiStore.setState({ inlineFrames: [] });
  });

  it("hides Run and its menu, which the host refuses, and keeps Append", async () => {
    const user = userEvent.setup();
    useUiStore.setState({
      inlineFrames: [
        {
          depth: 1,
          address: null,
          committed: true,
          label: "Step 2",
          summary: "Inline workflow",
        },
      ],
    });
    renderFooter();

    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More options" })).toBeNull();
    const queue = screen.getByRole("button", { name: "Append" });
    expect(queue).toBeEnabled();
    expect(queue).toHaveAttribute("title", "Append this prompt");
    await user.click(queue);
    expect(defaultProps.onQueue).toHaveBeenCalledTimes(1);
  });

  it("keeps Run outside a projection", () => {
    renderFooter();
    expect(screen.getByRole("button", { name: "Run" })).toBeInTheDocument();
  });
});

describe("EditorFooter with a preset open", () => {
  it("reads Save, titles it for the preset and has no Delete", async () => {
    const user = userEvent.setup();
    const onUpdate = vi.fn();
    renderFooter({ isEditMode: true, isPresetMode: true, onUpdate });

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toHaveAttribute("title", "Save the step to the preset");
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Append" })).toBeNull();
    await user.click(save);
    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it("disables Save without content", () => {
    renderFooter({ isEditMode: true, isPresetMode: true, hasContent: false });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("disables Save with the reason when the preset's source is read-only", () => {
    renderFooter({
      isEditMode: true,
      isPresetMode: true,
      presetSaveBlockedReason: "Settings are read-only.",
    });
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("title", "Settings are read-only.");
  });

  it("shows Cancel then Update, with no Delete, for an ordinary edit", () => {
    renderFooter({ isEditMode: true });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const update = screen.getByRole("button", { name: "Update" });
    // Update takes Run's rightmost slot, so the rightmost button always commits.
    expect(
      cancel.compareDocumentPosition(update) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(update.nextElementSibling).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });
});
