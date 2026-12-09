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
import { WorkflowPropertiesPanel } from "@components/layout/WorkflowPropertiesPanel";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useSecretRegistryStore } from "@store/secretRegistryStore";
import { DRAWER_PAGES } from "@/types/drawerPages";
import { MESSAGE_TYPES, SETTING_SCOPES } from "@root/types/DashboardConstants";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import { GLOBAL_SETTINGS_TABS } from "@root/types/DashboardConstants";
import type { WorktreePresets } from "@root/types/CtrlYokeTypes";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";

const postMessage = vi.fn();

const PRESETS: WorktreePresets = {
  lane: { mode: "managed", merge: true, setup: "npm ci" },
  docs: { mode: "named", branch: "agent/docs" },
};

function openProjection(singleStep?: true): void {
  const frame: InlineProjectionViewFrame = {
    depth: 1,
    address: null,
    committed: true,
    label: "Step 2",
    summary: "Step 2",
    ...(singleStep ? { singleStep } : {}),
  };
  useUiStore.setState({ inlineFrames: [frame] });
}

function sectionToggle(): HTMLElement {
  return screen.getByRole("button", { name: /^Worktree presets \(/ });
}

function lastPostedPresets(): unknown {
  const posted = postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter(
      (message) => message.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES
    )
    .pop();
  if (!posted) throw new Error("No properties update was posted");
  return (posted.properties as { worktreePresets: unknown }).worktreePresets;
}

describe("WorkflowPropertiesPanel worktree presets section", () => {
  beforeAll(() => {
    if (!Range.prototype.getClientRects) {
      Object.defineProperty(Range.prototype, "getClientRects", {
        configurable: true,
        value: () => [],
      });
    }
  });

  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useWorkflowStore.temporal.getState().clear();
    useEditorStore.getState().resetEditor();
    useSettingsStore.getState().resetSettings();
    useSettingsStore.getState().updateGlobalSetting("worktree", false);
    useSettingsStore.getState().updateGlobalSetting("worktreePresets", {});
    useSettingsStore
      .getState()
      .updateGlobalSetting("defaultWorktreePresets", []);
    useSettingsStore.setState({ fullGlobalSettings: undefined });
    useUiStore.getState().resetUi();
    useUiStore.setState({
      settingsCollapsed: false,
      workflowPropertiesActivePage: DRAWER_PAGES.DEFINITIONS,
    });
    useSecretRegistryStore.getState().resetSecretRegistry();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
  });

  afterEach(cleanup);

  it("renders a collapsed section with the preset count", () => {
    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktreePresets: PRESETS });
    render(<WorkflowPropertiesPanel />);

    expect(sectionToggle()).toHaveTextContent("Worktree presets (2)");
    expect(sectionToggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("writes the catalog through the properties update when a preset is added", () => {
    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktreePresets: PRESETS });
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(sectionToggle());
    fireEvent.change(screen.getByLabelText("New preset name"), {
      target: { value: "spike" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add preset" }));

    expect(Object.keys(lastPostedPresets() as object)).toEqual([
      "lane",
      "docs",
      "spike",
    ]);
    expect(
      useSettingsStore.getState().workflowProperties.worktreePresets
    ).toHaveProperty("spike");
  });

  it("shows each projection's own map for a queue and for a single-step inline root", () => {
    openProjection();
    useSettingsStore
      .getState()
      .setInheritedWorkflowProperties({}, { parent: { mode: "managed" } });
    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktreePresets: PRESETS });
    const { unmount } = render(<WorkflowPropertiesPanel />);
    expect(sectionToggle()).toHaveTextContent("Worktree presets (2)");
    unmount();

    openProjection(true);
    render(<WorkflowPropertiesPanel />);
    expect(sectionToggle()).toHaveTextContent("Worktree presets (2)");
  });

  it("counts a root reference against its own map only at the top level", () => {
    useSettingsStore.getState().setWorkflowProperties({
      worktree: { use: "lane" },
      worktreePresets: PRESETS,
    });
    const { unmount } = render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(screen.getByTestId("worktree-presets-row-lane")).toHaveTextContent(
      "1 use"
    );
    unmount();

    // Inside an inline projection the root reference resolves against the
    // containing workflow's catalog, so the projection's own `lane` is unused.
    openProjection();
    useSettingsStore
      .getState()
      .setInheritedWorkflowProperties({}, { lane: { mode: "managed" } });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(screen.getByTestId("worktree-presets-row-lane")).toHaveTextContent(
      "Unused"
    );
  });

  it("warns when a named preset's branch is the resolved workflow worktree's", () => {
    openProjection();
    useSettingsStore.getState().setInheritedWorkflowProperties(
      {},
      {
        parentDocs: { mode: "named", branch: "agent/docs" },
      }
    );
    useSettingsStore.getState().setWorkflowProperties({
      worktree: { use: "parentDocs" },
      worktreePresets: PRESETS,
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(screen.getByTestId("worktree-presets-row-docs")).toHaveTextContent(
      "This branch is the workflow's own worktree"
    );
  });

  it("Edit preset reveals the section and expands that preset's row", () => {
    useSettingsStore.getState().setWorkflowProperties({
      worktree: { use: "docs" },
      worktreePresets: PRESETS,
    });
    // The reference summary is on Harness; Edit preset reveals Definitions.
    useUiStore.setState({ workflowPropertiesActivePage: DRAWER_PAGES.HARNESS });
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(screen.getByRole("button", { name: /Edit preset/ }));

    expect(sectionToggle()).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByTestId("worktree-presets-body-docs")
    ).toBeInTheDocument();
    expect(useUiStore.getState().worktreePresetRevealRequest).toBeNull();
  });

  it("offers no Edit preset inside an inline projection", () => {
    openProjection();
    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktree: { use: "docs" } });
    useSettingsStore.getState().setInheritedWorkflowProperties({}, PRESETS);
    useUiStore.setState({ workflowPropertiesActivePage: DRAWER_PAGES.HARNESS });
    render(<WorkflowPropertiesPanel />);

    // The summary shows (the reference resolves in the containing catalog),
    // but that catalog belongs to the parent's view.
    expect(
      screen.getByRole("button", { name: /Customize/ })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Edit preset/ })).toBeNull();
  });

  describe("library rows", () => {
    const worktreePresets = () =>
      useSettingsStore.getState().workflowProperties.worktreePresets;
    const open = () => fireEvent.click(sectionToggle());

    it("opens the library card in Settings from the section header", () => {
      useUiStore.setState({ globalSettingsOpen: false });
      render(<WorkflowPropertiesPanel />);
      // Condition presets come first under Presets, then Worktree presets.
      fireEvent.click(
        screen.getAllByRole("button", { name: /Open library/ })[1]
      );
      const state = useUiStore.getState();
      expect(state.globalSettingsOpen).toBe(true);
      expect(state.globalSettingsActiveTab).toBe(GLOBAL_SETTINGS_TABS.WORKFLOW);
      expect(state.globalSettingsRevealRequest).toMatchObject({
        id: "landmark:definitions.worktreePresets",
      });
    });

    it("lists built-in, library, then workflow-only rows, counting only the workflow's own", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktreePresets", PRESETS);
      useSettingsStore.getState().setWorkflowProperties({
        worktreePresets: { mine: { mode: "managed" } },
      });
      render(<WorkflowPropertiesPanel />);
      open();
      expect(sectionToggle()).toHaveTextContent("Worktree presets (1)");
      const order = screen
        .getAllByRole("button", { name: /^\S+ preset$/ })
        .map((b) => b.getAttribute("aria-label"))
        .filter(Boolean);
      expect(order).toEqual([
        "isolated preset",
        "merge-back preset",
        "lane preset",
        "docs preset",
        "mine preset",
      ]);
      expect(screen.getAllByText("Workflow only")).toHaveLength(1);
      expect(
        screen.getByLabelText("Include isolated in this workflow")
      ).not.toBeChecked();
      expect(
        screen.getByLabelText("Include lane in this workflow")
      ).not.toBeChecked();
      expect(
        screen.queryByLabelText("Include mine in this workflow")
      ).not.toBeInTheDocument();
    });

    it("copies the entry in when checked and removes it when unchecked", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktreePresets", PRESETS);
      render(<WorkflowPropertiesPanel />);
      open();
      fireEvent.click(screen.getByLabelText("Include lane in this workflow"));
      fireEvent.click(
        screen.getByLabelText("Include merge-back in this workflow")
      );
      expect(worktreePresets()).toEqual({
        lane: PRESETS.lane,
        "merge-back": { mode: "managed", merge: true },
      });
      fireEvent.click(screen.getByLabelText("Include lane in this workflow"));
      expect(Object.keys(worktreePresets() ?? {})).toEqual(["merge-back"]);
      expect(lastPostedPresets()).toEqual({
        "merge-back": { mode: "managed", merge: true },
      });
    });

    it("offers Duplicate on every row and Delete only on workflow-only rows", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktreePresets", PRESETS);
      useSettingsStore.getState().setWorkflowProperties({
        worktreePresets: {
          isolated: { mode: "managed" },
          lane: PRESETS.lane,
          mine: { mode: "managed" },
        },
      });
      render(<WorkflowPropertiesPanel />);
      open();
      for (const name of ["isolated", "merge-back", "lane", "docs"]) {
        expect(
          screen.getByRole("button", { name: `Duplicate preset ${name}` })
        ).toBeInTheDocument();
        expect(
          screen.queryByRole("button", { name: `Delete preset ${name}` })
        ).not.toBeInTheDocument();
      }
      expect(
        screen.getByRole("button", { name: "Duplicate preset mine" })
      ).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", { name: "Delete preset mine" })
      );
      expect(worktreePresets()).toEqual({
        isolated: { mode: "managed" },
        lane: PRESETS.lane,
      });
    });

    it("duplicates an included library row as a workflow-only copy", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktreePresets", PRESETS);
      useSettingsStore.getState().setWorkflowProperties({
        worktreePresets: { lane: { ...PRESETS.lane, setup: "pnpm i" } },
      });
      render(<WorkflowPropertiesPanel />);
      open();
      fireEvent.click(
        screen.getByRole("button", { name: "Duplicate preset lane" })
      );
      expect(worktreePresets()).toEqual({
        lane: { ...PRESETS.lane, setup: "pnpm i" },
        laneCopy: { ...PRESETS.lane, setup: "pnpm i" },
      });
    });

    it("removes a referenced preset on uncheck and the reference warns", () => {
      useSettingsStore.getState().setWorkflowProperties({
        worktree: { use: "isolated" },
        worktreePresets: { isolated: { mode: "managed" } },
      });
      render(<WorkflowPropertiesPanel />);
      open();
      fireEvent.click(
        screen.getByLabelText("Include isolated in this workflow")
      );
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "1 reference uses 'isolated'"
      );
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(
        screen.getByLabelText("Include isolated in this workflow")
      ).toBeChecked();
      fireEvent.click(
        screen.getByLabelText("Include isolated in this workflow")
      );
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      expect(worktreePresets()).toEqual({});
      // The reference lives on Harness; the catalog is on Definitions.
      fireEvent.click(screen.getByRole("tab", { name: "Harness" }));
      expect(
        screen.getByText(/Preset 'isolated' isn't defined in this workflow/i)
      ).toBeInTheDocument();
    });

    it("marks only unused workflow rows and removes an unreferenced row without asking", () => {
      useSettingsStore.getState().setWorkflowProperties({
        worktree: { use: "isolated" },
        worktreePresets: {
          isolated: { mode: "managed" },
          "merge-back": { mode: "managed" },
        },
      });
      render(<WorkflowPropertiesPanel />);
      open();
      expect(
        screen.getByTestId("worktree-presets-row-isolated")
      ).not.toHaveTextContent("Unused");
      expect(
        screen.getByTestId("worktree-presets-row-merge-back")
      ).toHaveTextContent("Unused");
      fireEvent.click(
        screen.getByLabelText("Include merge-back in this workflow")
      );
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(
        screen.getByTestId("worktree-presets-row-merge-back")
      ).not.toHaveTextContent("Unused");
    });

    it("shows a differing copy with an undoable Reset", () => {
      useSettingsStore.getState().setWorkflowProperties({
        worktreePresets: { "merge-back": { mode: "managed" } },
      });
      render(<WorkflowPropertiesPanel />);
      open();
      fireEvent.click(
        within(
          screen.getByText("Differs from built-in").parentElement!
        ).getByRole("button", { name: "Reset" })
      );
      expect(worktreePresets()).toEqual({
        "merge-back": { mode: "managed", merge: true },
      });
      expect(lastPostedPresets()).toEqual({
        "merge-back": { mode: "managed", merge: true },
      });
      expect(screen.queryByText("Differs from built-in")).toBeNull();
    });

    it.each([SETTING_SCOPES.USER, SETTING_SCOPES.WORKSPACE] as const)(
      "saves only the %s library",
      (scope) => {
        const mine = { mode: "managed" as const, setup: "npm ci" };
        useSettingsStore.setState({
          fullGlobalSettings: {
            settings: CTRLYOKE_SETTINGS_DEFAULTS,
            sources: {},
            isMultiRoot: false,
            worktreePresetsByScope: {
              user: { userExisting: mine },
              workspace: { workspaceExisting: mine },
            },
          } as unknown as NonNullable<
            ReturnType<typeof useSettingsStore.getState>["fullGlobalSettings"]
          >,
        });
        useSettingsStore
          .getState()
          .setWorkflowProperties({ worktreePresets: { mine } });
        render(<WorkflowPropertiesPanel />);
        open();
        fireEvent.click(
          screen.getByRole("button", { name: "Save to library" })
        );
        act(() => {
          const current = useSettingsStore.getState().fullGlobalSettings!;
          useSettingsStore.setState({ fullGlobalSettings: { ...current } });
        });
        if (scope === SETTING_SCOPES.WORKSPACE) {
          fireEvent.click(
            screen.getByRole("button", { name: "Library scope for mine" })
          );
          fireEvent.click(
            within(screen.getByRole("listbox")).getByRole("button", {
              name: "Workspace",
            })
          );
        }
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        expect(postMessage).toHaveBeenCalledWith({
          type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
          path: "worktreePresets.mine",
          scope,
          value: mine,
        });
      }
    );

    it("shows the named note on included and preview named rows", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktreePresets", PRESETS);
      render(<WorkflowPropertiesPanel />);
      open();
      const note = /shares one worktree, even across workflows/;
      expect(
        within(screen.getByTestId("worktree-presets-row-docs")).getByText(note)
      ).toBeInTheDocument();
      fireEvent.click(screen.getByLabelText("Include docs in this workflow"));
      expect(
        within(screen.getByTestId("worktree-presets-row-docs")).getByText(note)
      ).toBeInTheDocument();
    });

    it("checks conflict warnings on the workflow's own map only", () => {
      useSettingsStore.getState().updateGlobalSetting("worktreePresets", {
        docs: { mode: "named", branch: "agent/docs" },
      });
      useSettingsStore.getState().setWorkflowProperties({
        worktree: { mode: "named", branch: "agent/docs" },
      });
      render(<WorkflowPropertiesPanel />);
      open();
      expect(
        screen.getByTestId("worktree-presets-row-docs")
      ).not.toHaveTextContent("This branch is the workflow's own worktree");
      fireEvent.click(screen.getByLabelText("Include docs in this workflow"));
      expect(screen.getByTestId("worktree-presets-row-docs")).toHaveTextContent(
        "This branch is the workflow's own worktree"
      );
    });
  });

  describe("Reset all to defaults", () => {
    const worktreePresets = () =>
      useSettingsStore.getState().workflowProperties.worktreePresets;
    const resetAll = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Reset all to defaults" })
      );

    it("reseeds the defaults and keeps a referenced preset", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktreePresets", PRESETS);
      useSettingsStore
        .getState()
        .updateGlobalSetting("defaultWorktreePresets", ["lane", "isolated"]);
      useSettingsStore.getState().setWorkflowProperties({
        worktree: { use: "keep" },
        worktreePresets: {
          keep: { mode: "managed", setup: "make" },
          drop: { mode: "managed" },
        },
      });
      render(<WorkflowPropertiesPanel />);
      resetAll();
      expect(Object.keys(worktreePresets() ?? {}).sort()).toEqual([
        "isolated",
        "keep",
        "lane",
      ]);
      expect(worktreePresets()?.lane).toEqual(PRESETS.lane);
    });

    it("leaves the map undefined when nothing seeds and the workflow had none", () => {
      render(<WorkflowPropertiesPanel />);
      resetAll();
      expect(worktreePresets()).toBeUndefined();
    });
  });
});
