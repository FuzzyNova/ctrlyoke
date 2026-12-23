import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { EditorView } from "@codemirror/view";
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
import { harnessIconSrc } from "../../fixtures/harnessIconSrc";
import { useEditorStore } from "@store/editorStore";
import {
  useSettingsStore,
  type EditableWorkflowProperties,
} from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { BUILT_IN_CONDITION_PRESETS } from "@root/types/BuiltInConditionPresets";
import { useWorkflowStore } from "@store/workflowStore";
import { useSecretRegistryStore } from "@store/secretRegistryStore";
import { defineWorkflowVariable } from "@utils/workflowVars";
import { DRAWER_PAGES } from "@/types/drawerPages";
import {
  CONDITION_ACTIONS,
  EXECUTION_MODES,
  HARNESS_IDS,
  HOOK_EVENT_NAMES,
  GLOBAL_SETTINGS_TABS,
  HEADLESS_APPROVAL_POLICIES,
  MESSAGE_TYPES,
  PERMISSION_MODES,
  PICKER_SHORTCUT_TARGETS,
  PRIOR_CONTEXT_DETAILS,
  PRIOR_CONTEXT_KEYWORDS,
  PROMPT_PROPERTIES,
  SETTING_PATHS,
  SETTING_SCOPES,
  WORKTREE_MODES,
  type PickerShortcutTarget,
} from "@root/types/DashboardConstants";

const postMessage = vi.fn();

function chooseCondition(label: string, option: string): void {
  fireEvent.click(
    screen.getByRole("button", { name: new RegExp(`^${label}, property`) })
  );
  const row = within(screen.getByRole("listbox"))
    .getAllByRole("button")
    .find((button) => button.textContent?.trim().startsWith(option));
  if (!row) throw new Error(`Missing option ${option}`);
  fireEvent.click(row);
}

function resetStores(): void {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useEditorStore.getState().resetEditor();
  useSettingsStore.getState().resetSettings();
  useSettingsStore.setState({ fullGlobalSettings: null });
  useUiStore.getState().resetUi();
  useUiStore.setState({
    settingsCollapsed: false,
    workflowPropertiesActivePage: DRAWER_PAGES.HARNESS,
  });
  useSecretRegistryStore.getState().resetSecretRegistry();
}

describe("WorkflowPropertiesPanel permissions", () => {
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

  it("navigates from a preset reference and the empty hint to the presets editor", () => {
    useSettingsStore.getState().updateWorkflowProperty("conditions", {
      verify: { usedAs: "endCondition", script: "npm test" },
    });
    useSettingsStore
      .getState()
      .updateWorkflowProperty("endCondition", { use: "verify" });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
    fireEvent.click(screen.getByRole("button", { name: /Edit preset/ }));
    expect(
      screen.getByRole("button", { name: /Condition presets \(1\)/i })
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText(/Editing a preset changes it everywhere/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "verify preset" })
    ).toHaveAttribute("aria-expanded", "true");
  });

  describe("presets library rows", () => {
    function openPresets(): void {
      fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
      fireEvent.click(
        screen.getByRole("button", { name: /Condition presets \(\d+\)/i })
      );
    }
    const conditions = () =>
      useSettingsStore.getState().workflowProperties.conditions;

    it("opens the preset library in Settings from the section header", () => {
      useUiStore.setState({ globalSettingsOpen: false });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
      // Condition presets come first under Presets, then Worktree presets.
      fireEvent.click(
        screen.getAllByRole("button", { name: /Open library/ })[0]
      );
      const state = useUiStore.getState();
      expect(state.globalSettingsOpen).toBe(true);
      expect(state.globalSettingsActiveTab).toBe(GLOBAL_SETTINGS_TABS.WORKFLOW);
      expect(state.globalSettingsRevealRequest).toMatchObject({
        id: "landmark:definitions.conditionPresets",
        page: "definitions",
      });
    });

    it("lists built-in, library, then workflow-only presets, counting only the workflow's own", () => {
      useSettingsStore.getState().updateGlobalSetting("conditionPresets", {
        zlib: { usedAs: "endCondition", script: "lib" },
      });
      useSettingsStore.getState().updateWorkflowProperty("conditions", {
        mine: { usedAs: "endCondition", script: "mine" },
      });
      render(<WorkflowPropertiesPanel />);
      openPresets();
      expect(
        screen.getByRole("button", { name: "Condition presets (1)" })
      ).toBeInTheDocument();
      const order = screen
        .getAllByRole("button", { name: /^\S+ preset$/ })
        .map((b) => b.getAttribute("aria-label"))
        .filter(Boolean);
      expect(order).toEqual([
        ...Object.keys(BUILT_IN_CONDITION_PRESETS).map((n) => `${n} preset`),
        "zlib preset",
        "mine preset",
      ]);
      expect(screen.getAllByText("Workflow only")).toHaveLength(1);
      expect(
        screen.getByLabelText("Include committed in this workflow")
      ).not.toBeChecked();
      expect(
        screen.queryByLabelText("Include mine in this workflow")
      ).not.toBeInTheDocument();
    });

    it("copies a built-in or library entry in when checked", () => {
      useSettingsStore.getState().updateGlobalSetting("conditionPresets", {
        lib: { usedAs: "endCondition", script: "lib" },
      });
      render(<WorkflowPropertiesPanel />);
      openPresets();
      fireEvent.click(screen.getByLabelText("Include lib in this workflow"));
      fireEvent.click(
        screen.getByLabelText("Include committed in this workflow")
      );
      expect(conditions()?.lib).toEqual({
        usedAs: "endCondition",
        script: "lib",
      });
      expect(conditions()?.committed?.script).toBe(
        "git status --porcelain 2>&1"
      );
    });

    it("removes a referenced preset on uncheck and the reference warns", () => {
      useSettingsStore.getState().updateWorkflowProperty("conditions", {
        committed: { usedAs: "endCondition", script: "edited" },
      });
      useSettingsStore
        .getState()
        .updateWorkflowProperty("endCondition", { use: "committed" });
      render(<WorkflowPropertiesPanel />);
      openPresets();
      expect(screen.getByText("1 use")).toBeInTheDocument();
      fireEvent.click(
        screen.getByLabelText("Include committed in this workflow")
      );
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "1 reference uses 'committed'"
      );
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(
        screen.getByLabelText("Include committed in this workflow")
      ).toBeChecked();
      fireEvent.click(
        screen.getByLabelText("Include committed in this workflow")
      );
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
      expect(conditions()).toEqual({});
      // The reference lives on Validation; the catalog is on Definitions.
      fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
      expect(
        screen.getByText(/Preset 'committed' isn't defined in this workflow/i)
      ).toBeInTheDocument();
    });

    it("shows the workflow's copy for an included name and a preview otherwise", () => {
      useSettingsStore.getState().updateWorkflowProperty("conditions", {
        committed: { usedAs: "endCondition", script: "edited" },
      });
      render(<WorkflowPropertiesPanel />);
      openPresets();
      expect(
        screen.getByTestId("condition-presets-committed-script")
      ).toHaveTextContent("edited");
    });

    it("shows differences and resets the workflow copy, ignoring key order", () => {
      useSettingsStore.getState().updateGlobalSetting("conditionPresets", {
        equal: { usedAs: "endCondition", script: "same" },
        changed: { usedAs: "endCondition", script: "source" },
      });
      useSettingsStore.getState().updateWorkflowProperty("conditions", {
        equal: { script: "same", usedAs: "endCondition" },
        changed: { usedAs: "endCondition", script: "edited" },
        committed: { usedAs: "endCondition", script: "edited" },
      });
      render(<WorkflowPropertiesPanel />);
      openPresets();
      expect(screen.getAllByText("Differs from library")).toHaveLength(1);
      expect(screen.getByText("Differs from built-in")).toBeInTheDocument();
      fireEvent.click(
        within(
          screen.getByText("Differs from library").parentElement!
        ).getByRole("button", { name: "Reset" })
      );
      expect(conditions()?.changed?.script).toBe("source");
      expect(
        screen.queryByText("Differs from library")
      ).not.toBeInTheDocument();
    });

    it.each([SETTING_SCOPES.USER, SETTING_SCOPES.WORKSPACE] as const)(
      "saves only the %s library",
      (scope) => {
        const mine = { usedAs: "endCondition" as const, script: "mine" };
        useSettingsStore.setState({
          fullGlobalSettings: {
            settings: CTRLYOKE_SETTINGS_DEFAULTS,
            sources: {},
            isMultiRoot: false,
            conditionPresetsByScope: {
              user: { userExisting: mine },
              workspace: { workspaceExisting: mine },
            },
          } as unknown as NonNullable<
            ReturnType<typeof useSettingsStore.getState>["fullGlobalSettings"]
          >,
        });
        useSettingsStore
          .getState()
          .updateWorkflowProperty("conditions", { mine });
        render(<WorkflowPropertiesPanel />);
        openPresets();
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
          path: "conditionPresets.mine",
          scope,
          value: mine,
        });
      }
    );

    it.each([false, true])(
      "offers Duplicate, not Delete, on a built-in row (included: %s)",
      (included) => {
        if (included) {
          useSettingsStore.getState().updateWorkflowProperty("conditions", {
            committed: { usedAs: "endCondition", script: "edited" },
          });
        }
        render(<WorkflowPropertiesPanel />);
        openPresets();
        expect(
          screen.getByRole("button", { name: "Duplicate preset committed" })
        ).toBeInTheDocument();
        expect(
          screen.queryByRole("button", { name: "Delete preset committed" })
        ).not.toBeInTheDocument();
      }
    );

    it("offers Duplicate and Delete, and no checkbox, on a workflow-only row", () => {
      const mine = { usedAs: "endCondition" as const, script: "mine" };
      useSettingsStore
        .getState()
        .updateWorkflowProperty("conditions", { mine });
      render(<WorkflowPropertiesPanel />);
      openPresets();
      expect(
        screen.queryByLabelText("Include mine in this workflow")
      ).not.toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", { name: "Duplicate preset mine" })
      );
      expect(conditions()).toEqual({ mine, mineCopy: mine });
      fireEvent.click(
        screen.getByRole("button", { name: "Delete preset mine" })
      );
      expect(conditions()).toEqual({ mineCopy: mine });
    });
  });

  it("exposes the open panel as a named region", () => {
    render(<WorkflowPropertiesPanel />);

    expect(
      screen.getByRole("region", { name: "Workflow Properties" })
    ).toContainElement(screen.getByRole("tab", { name: "Harness" }));
  });

  it("restores the last-viewed tab after the panel unmounts and remounts", () => {
    // As a narrow-layout drawer the panel unmounts on close.
    const { unmount } = render(
      <WorkflowPropertiesPanel onRequestClose={() => {}} />
    );
    fireEvent.click(screen.getByRole("tab", { name: "Hooks" }));
    unmount();

    render(<WorkflowPropertiesPanel onRequestClose={() => {}} />);

    expect(screen.getByRole("tab", { name: "Hooks" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
  });

  it("labels workflow fields with their workflow-relative schema path", () => {
    render(<WorkflowPropertiesPanel />);

    const fieldLabel = screen.getByText("Harness", { selector: "label" });
    expect(fieldLabel).toHaveAttribute(
      "title",
      expect.stringContaining("property: harness")
    );
    expect(fieldLabel).toHaveAttribute(
      "aria-label",
      "Harness, property harness"
    );
  });

  describe("quota guard", () => {
    const usageGuard = () =>
      useSettingsStore.getState().workflowProperties.usageGuard;
    const openValidation = () => {
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
    };

    it("turns on at 90% and shows the threshold as a percentage", () => {
      openValidation();
      const toggle = screen.getByRole("checkbox", {
        name: "Enable Quota Guard",
      });
      expect(toggle).not.toBeChecked();
      expect(
        screen.queryByRole("spinbutton", { name: /Pause at percent used/ })
      ).toBeNull();

      fireEvent.click(toggle);

      expect(usageGuard()).toEqual({ pauseAtPercentUsed: 90 });
      const percent = screen.getByRole("spinbutton", {
        name: /Pause at percent used/,
      });
      expect(percent).toHaveValue(90);
      expect(percent.parentElement).toHaveTextContent("%");
    });

    it("commits only whole percentages from 1 to 100", () => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty("usageGuard", { pauseAtPercentUsed: 90 });
      openValidation();
      const percent = screen.getByRole("spinbutton", {
        name: /Pause at percent used/,
      });

      fireEvent.change(percent, { target: { value: "" } });
      expect(usageGuard()).toEqual({ pauseAtPercentUsed: 90 });
      fireEvent.change(percent, { target: { value: "150" } });
      expect(usageGuard()).toEqual({ pauseAtPercentUsed: 90 });
      fireEvent.change(percent, { target: { value: "75" } });
      expect(usageGuard()).toEqual({ pauseAtPercentUsed: 75 });
    });

    it("clears the key when turned off with no settings default", () => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty("usageGuard", { pauseAtPercentUsed: 90 });
      openValidation();

      fireEvent.click(
        screen.getByRole("checkbox", { name: "Enable Quota Guard" })
      );

      expect(usageGuard()).toBeUndefined();
    });

    it("shows the settings default and writes null to turn it off", () => {
      useSettingsStore.getState().updateGlobalSetting("defaultUsageGuard", {
        pauseAtPercentUsed: 80,
        fallbackHarnesses: [HARNESS_IDS.COPILOT_CLI],
      });
      openValidation();
      const toggle = screen.getByRole("checkbox", {
        name: "Enable Quota Guard",
      });
      expect(toggle).toBeChecked();
      expect(
        screen.getByRole("spinbutton", { name: /Pause at percent used/ })
      ).toHaveValue(80);
      expect(
        screen.getByRole("checkbox", { name: "Use Copilot CLI as a fallback" })
      ).toBeChecked();

      fireEvent.click(toggle);

      expect(usageGuard()).toBeNull();
    });

    it("keeps checked fallbacks in the order they are tried", () => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty("usageGuard", { pauseAtPercentUsed: 90 });
      openValidation();
      const fallback = (name: string) =>
        screen.getByRole("checkbox", { name: `Use ${name} as a fallback` });

      fireEvent.click(fallback("Copilot CLI"));
      fireEvent.click(fallback("Codex"));
      expect(usageGuard()).toEqual({
        pauseAtPercentUsed: 90,
        fallbackHarnesses: ["copilot-cli", "codex-cli"],
      });
      // Checked rows lead the list, each with a drag handle naming its position.
      expect(
        screen.getByRole("button", {
          name: "Drag to reorder Copilot CLI, fallback 1",
        })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", {
          name: "Drag to reorder Codex, fallback 2",
        })
      ).toBeInTheDocument();

      fireEvent.click(fallback("Copilot CLI"));
      fireEvent.click(fallback("Codex"));
      expect(usageGuard()).toEqual({ pauseAtPercentUsed: 90 });
    });

    it("outlines the workflow's own harness instead of labelling it", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("harness", HARNESS_IDS.CODEX_CLI);
      useSettingsStore
        .getState()
        .updateWorkflowProperty("usageGuard", { pauseAtPercentUsed: 90 });
      openValidation();
      const row = (name: string) =>
        screen
          .getByRole("checkbox", { name: `Use ${name} as a fallback` })
          .closest("[role=listitem]");

      expect(row("Codex")).toHaveClass("border-focus-border");
      expect(row("Codex")).toHaveAttribute(
        "title",
        expect.stringContaining("This workflow's harness")
      );
      expect(row("Copilot CLI")).not.toHaveClass("border-focus-border");
      expect(row("Copilot CLI")).not.toHaveAttribute("title");
    });

    it("drops resumeAtReset when it goes back to its default", () => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty("usageGuard", { pauseAtPercentUsed: 90 });
      openValidation();
      const resume = screen.getByRole("checkbox", {
        name: /Resume automatically/,
      });
      expect(resume).toBeChecked();

      fireEvent.click(resume);
      expect(usageGuard()).toEqual({
        pauseAtPercentUsed: 90,
        resumeAtReset: false,
      });
      fireEvent.click(resume);
      expect(usageGuard()).toEqual({ pauseAtPercentUsed: 90 });
    });

    it("sets the workflow's guard as the settings default", () => {
      useSettingsStore.getState().updateWorkflowProperty("usageGuard", {
        pauseAtPercentUsed: 85,
        fallbackHarnesses: [HARNESS_IDS.COPILOT_CLI],
      });
      openValidation();

      fireEvent.click(screen.getByRole("button", { name: "Set as Default" }));

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MESSAGE_TYPES.SET_AS_DEFAULT,
          property: PROMPT_PROPERTIES.USAGE_GUARD,
          value: {
            pauseAtPercentUsed: 85,
            fallbackHarnesses: [HARNESS_IDS.COPILOT_CLI],
          },
        })
      );
    });

    it("hides Set as Default when the guard matches the settings default", () => {
      useSettingsStore.getState().updateGlobalSetting("defaultUsageGuard", {
        pauseAtPercentUsed: 90,
      });
      useSettingsStore.getState().updateWorkflowProperty("usageGuard", {
        pauseAtPercentUsed: 90,
        resumeAtReset: true,
      });
      openValidation();

      expect(
        screen.queryByRole("button", { name: "Set as Default" })
      ).toBeNull();
    });
  });

  it("supports unlimited and custom workflow step caps, with no Inherit entry", () => {
    useSettingsStore.getState().updateGlobalSetting("maxSteps", 100);
    useSettingsStore.getState().updateWorkflowProperty("maxSteps", 7);
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));

    const maxSteps = () =>
      screen.getByRole("button", { name: /property maxSteps/ });
    expect(maxSteps()).toHaveTextContent("Custom");

    fireEvent.click(maxSteps());
    // A run copies `queue.maxSteps` when it starts, so the workflow has no
    // Inherit entry; only the value it holds.
    expect(
      within(screen.getByRole("listbox"))
        .getAllByRole("button")
        .map((option) => option.textContent)
    ).toEqual(["Unlimited", "Custom"]);
    fireEvent.click(screen.getByRole("button", { name: /^Unlimited/ }));
    expect(useSettingsStore.getState().workflowProperties.maxSteps).toBe(-1);
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        property: PROMPT_PROPERTIES.MAX_STEPS,
        value: -1,
      })
    );

    fireEvent.click(maxSteps());
    const customOptions = screen.getAllByRole("button", { name: /^Custom/ });
    fireEvent.click(customOptions[customOptions.length - 1]);
    expect(useSettingsStore.getState().workflowProperties.maxSteps).toBe(100);
    expect(screen.getByLabelText(/^Max Steps Custom/)).toHaveValue("100");
  });

  it("shows the settings step cap while the workflow holds none", () => {
    useSettingsStore.getState().updateGlobalSetting("maxSteps", 42);
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));

    expect(
      screen.getByRole("button", { name: /property maxSteps/ })
    ).toHaveTextContent("Custom");
    expect(screen.getByLabelText(/^Max Steps Custom/)).toHaveValue("42");

    act(() => {
      useSettingsStore.getState().updateGlobalSetting("maxSteps", -1);
    });
    expect(
      screen.getByRole("button", { name: /property maxSteps/ })
    ).toHaveTextContent("Unlimited");
  });

  it("prefills Custom with 100 when the cap is unlimited", () => {
    useSettingsStore.getState().updateGlobalSetting("maxSteps", -1);
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));

    fireEvent.click(screen.getByRole("button", { name: /property maxSteps/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Custom/ }));
    expect(useSettingsStore.getState().workflowProperties.maxSteps).toBe(100);
    expect(screen.getByLabelText(/^Max Steps Custom/)).toHaveValue("100");
  });

  it("shows Set as Default only for a present step cap that differs globally", () => {
    useSettingsStore.getState().updateGlobalSetting("maxSteps", 100);
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));

    expect(
      screen.queryByRole("button", { name: "Set as Default" })
    ).not.toBeInTheDocument();

    act(() => {
      useSettingsStore.getState().updateWorkflowProperty("maxSteps", 100);
    });
    expect(
      screen.queryByRole("button", { name: "Set as Default" })
    ).not.toBeInTheDocument();

    act(() => {
      useSettingsStore.getState().updateWorkflowProperty("maxSteps", 50);
    });
    expect(
      screen.getByRole("button", { name: "Set as Default" })
    ).toBeInTheDocument();
  });

  it("posts the raw unlimited value when setting Max Steps as default", () => {
    useSettingsStore.getState().updateGlobalSetting("maxSteps", 100);
    useSettingsStore.getState().updateWorkflowProperty("maxSteps", -1);
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));

    fireEvent.click(screen.getByRole("button", { name: "Set as Default" }));

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SET_AS_DEFAULT,
        property: PROMPT_PROPERTIES.MAX_STEPS,
        value: -1,
      })
    );
  });

  it("shows the global permission mode when a new workflow has no override", () => {
    useSettingsStore.getState().updateGlobalSetting("toolPermissions", {
      mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL,
      allowedTools: [],
      deniedTools: [],
    });

    render(<WorkflowPropertiesPanel />);

    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    expect(
      screen.getByText("Dangerously Allow All (yolo)")
    ).toBeInTheDocument();
  });

  it("shows the workflow's headless approval values with Set as Default and no Inherit", () => {
    const permissions = {
      mode: PERMISSION_MODES.CUSTOM,
      allowedTools: [],
      deniedTools: [],
    };
    useSettingsStore.getState().updateGlobalSetting("toolPermissions", {
      ...permissions,
      headlessApprovals: HEADLESS_APPROVAL_POLICIES.DENY,
      headlessApprovalTimeoutSec: 60,
    });
    useSettingsStore.getState().updateWorkflowProperty("toolPermissions", {
      ...permissions,
      headlessApprovals: HEADLESS_APPROVAL_POLICIES.ASK,
      headlessApprovalTimeoutSec: 90,
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    const policy = screen.getByRole("button", {
      name: /^Headless Approval Requests/,
    });
    expect(policy).toHaveTextContent("Ask in dashboard");
    fireEvent.click(policy);
    expect(
      within(screen.getByRole("listbox")).queryByText(/^Inherit/)
    ).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(
      screen.getByLabelText("Headless approval timeout in seconds")
    ).toHaveValue(90);
    expect(screen.queryByText("Use default")).not.toBeInTheDocument();

    const buttons = screen.getAllByRole("button", { name: "Set as Default" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SET_AS_DEFAULT,
        property: SETTING_PATHS.DEFAULTS_TOOL_PERMISSIONS_HEADLESS_APPROVALS,
        value: HEADLESS_APPROVAL_POLICIES.ASK,
      })
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SET_AS_DEFAULT,
        property:
          SETTING_PATHS.DEFAULTS_TOOL_PERMISSIONS_HEADLESS_APPROVAL_TIMEOUT_SEC,
        value: 90,
      })
    );
  });

  it("hides the headless approval Set as Default links when they match settings", () => {
    const permissions = {
      mode: PERMISSION_MODES.CUSTOM,
      allowedTools: [],
      deniedTools: [],
      headlessApprovals: HEADLESS_APPROVAL_POLICIES.ASK,
      headlessApprovalTimeoutSec: 90,
    };
    useSettingsStore
      .getState()
      .updateGlobalSetting("toolPermissions", permissions);
    useSettingsStore
      .getState()
      .updateWorkflowProperty("toolPermissions", permissions);

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    expect(
      screen.queryByRole("button", { name: "Set as Default" })
    ).not.toBeInTheDocument();
  });

  it("keeps authored tool lists editable for a mode-only harness", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("harness", HARNESS_IDS.CODEX_CLI);
    useSettingsStore.getState().updateWorkflowProperty("toolPermissions", {
      mode: PERMISSION_MODES.CUSTOM,
      allowedTools: ["shell(git:*)"],
      deniedTools: ["shell(rm:*)"],
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    expect(screen.getByLabelText("Allowed Tools")).not.toBeDisabled();
    expect(screen.getByLabelText("Denied Tools")).not.toBeDisabled();
  });

  it("keeps both permission lists editable in auto mode", () => {
    useSettingsStore.getState().updateWorkflowProperty("toolPermissions", {
      mode: PERMISSION_MODES.AUTO,
      allowedTools: ["shell(git:*)"],
      deniedTools: ["shell(rm:*)"],
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    expect(screen.getByLabelText("Allowed Tools")).not.toBeDisabled();
    expect(screen.getByLabelText("Denied Tools")).not.toBeDisabled();
  });

  it("reflects effective secret grants and shows the active summary", () => {
    useSecretRegistryStore.getState().setEntries("workspace", [
      {
        name: "API_TOKEN",
        scope: "workspace",
        state: "managed-and-set",
        usedBy: { mcpServers: [], workflows: [] },
      },
      {
        name: "OTHER_TOKEN",
        scope: "workspace",
        state: "from-environment-and-detected",
        usedBy: { mcpServers: [], workflows: [] },
      },
    ]);
    useSettingsStore
      .getState()
      .updateWorkflowProperty("secrets", ["API_TOKEN"]);

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    fireEvent.click(
      screen.getByRole("button", { name: "Secrets, property secrets" })
    );

    expect(
      screen.getByRole("button", { name: "API_TOKEN" })
    ).toBeInTheDocument();
    expect(screen.getByText("Active: API_TOKEN")).toBeInTheDocument();
  });

  it("locks inline-referenced names and keeps them granted after null clears inheritance", () => {
    useSecretRegistryStore.getState().setEntries("workspace", [
      {
        name: "INLINE_TOKEN",
        scope: "workspace",
        state: "managed-and-set",
        usedBy: { mcpServers: [], workflows: [] },
      },
    ]);
    useSettingsStore.getState().updateWorkflowProperty("secrets", null);
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.yaml",
      workflowName: "Inline secret workflow",
      steps: [{ prompt: "Use !INLINE_TOKEN", secrets: null }],
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Secrets, property secrets" })
    );
    fireEvent.click(
      screen.getByRole("button", { name: "INLINE_TOKENGranted by prompt text" })
    );

    expect(screen.getByText("Granted by prompt text")).toBeInTheDocument();
    expect(
      screen
        .getByRole("button", { name: "INLINE_TOKENGranted by prompt text" })
        .querySelector("input")
    ).toBeDisabled();
    expect(screen.getByText("Active: INLINE_TOKEN")).toBeInTheDocument();
    expect(useSettingsStore.getState().getEffectiveSecrets()).toEqual([]);
  });

  it("shows the default affordance when secret arrays differ", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("secrets", ["DEFAULT_TOKEN"]);
    useSettingsStore
      .getState()
      .updateWorkflowProperty("secrets", ["WORKFLOW_TOKEN"]);

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    expect(
      screen.getByRole("button", { name: /Set as Default/ })
    ).toBeInTheDocument();
  });

  it("surfaces an unresolved granted secret as a field diagnostic", () => {
    useSecretRegistryStore.getState().setEntries("workspace", [
      {
        name: "MISSING_TOKEN",
        scope: "workspace",
        state: "from-environment-and-not-found",
        usedBy: { mcpServers: [], workflows: [] },
      },
    ]);
    useSettingsStore
      .getState()
      .updateWorkflowProperty("secrets", ["MISSING_TOKEN"]);

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    expect(
      screen.getByText(
        'Secret "MISSING_TOKEN" is not available from the managed registry or environment.'
      )
    ).toBeInTheDocument();
  });

  it("preserves authored lists when the workflow harness changes", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("harness", HARNESS_IDS.CODEX_CLI);
    useSettingsStore.getState().updateWorkflowProperty("toolPermissions", {
      mode: PERMISSION_MODES.CUSTOM,
      allowedTools: ["shell(git:*)"],
      deniedTools: ["shell(rm:*)"],
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    expect(screen.getByLabelText("Allowed Tools")).toHaveTextContent(
      "shell(git:*)"
    );

    useSettingsStore
      .getState()
      .updateGlobalSetting("harness", HARNESS_IDS.ANTIGRAVITY_CLI);

    expect(screen.getByLabelText("Allowed Tools")).toHaveTextContent(
      "shell(git:*)"
    );
    expect(screen.getByLabelText("Denied Tools")).toHaveTextContent(
      "shell(rm:*)"
    );
  });

  it("seeds all inherited roots when switching trusted roots to Custom", async () => {
    const userRoot = "/home/user/library";
    const workspaceRoot = "/workspace/shared";
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      externalFileRootsByScope: {
        user: [userRoot],
        workspace: [{ path: workspaceRoot, decision: "allow" }],
      },
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    fireEvent.click(
      screen.getByRole("button", { name: /^Trusted External Roots/ })
    );
    fireEvent.click(screen.getByRole("button", { name: /^Custom/ }));

    expect(
      screen.getByTestId(`trusted-root-row-${userRoot}`)
    ).toBeInTheDocument();
    expect(
      screen.getByTestId(`trusted-root-row-${workspaceRoot}`)
    ).toBeInTheDocument();

    const pathInput = screen.getByRole("textbox", {
      name: "External directory path",
    });
    fireEvent.change(pathInput, { target: { value: "/workflow/only" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    const messages = postMessage.mock.calls
      .map(
        ([message]) =>
          message as {
            properties?: { trustedExternalRoots?: unknown };
          }
      )
      .filter((message) =>
        Object.prototype.hasOwnProperty.call(
          message.properties ?? {},
          "trustedExternalRoots"
        )
      );
    expect(
      messages[messages.length - 1]?.properties?.trustedExternalRoots
    ).toEqual([userRoot, workspaceRoot, "/workflow/only"]);
  });

  it("excludes pending and denied workspace roots from the inherited set", () => {
    const userRoot = "/home/user/library";
    const approvedRoot = "/workspace/shared";
    const pendingRoot = "/workspace/undecided";
    const deniedRoot = "/workspace/rejected";
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      externalFileRootsByScope: {
        user: [userRoot],
        workspace: [
          { path: approvedRoot, decision: "allow" },
          { path: pendingRoot },
          { path: deniedRoot, decision: "deny" },
        ],
      },
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    expect(
      screen.getByText("Inherit (2 folders)", { exact: false })
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /^Trusted External Roots/ })
    );
    fireEvent.click(screen.getByRole("button", { name: /^Custom/ }));

    expect(
      screen.getByTestId(`trusted-root-row-${userRoot}`)
    ).toBeInTheDocument();
    expect(
      screen.getByTestId(`trusted-root-row-${approvedRoot}`)
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId(`trusted-root-row-${pendingRoot}`)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId(`trusted-root-row-${deniedRoot}`)
    ).not.toBeInTheDocument();
  });

  const openTrustedRoots = () => {
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    return screen.getByRole("button", { name: /^Trusted External Roots/ });
  };

  const setDefaultRoots = (
    defaultTrustedExternalRoots: string[] | "all" | null | undefined
  ) => {
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      defaultTrustedExternalRoots,
      externalFileRootsByScope: {
        user: ["/trusted/a", "/trusted/b", "/trusted/c"],
        workspace: [],
      },
    });
  };

  it.each([
    ["unset", undefined, "Inherit (3 folders)"],
    ["all", "all" as const, "Inherit (3 folders)"],
    ["a one-folder list", ["/agents/only"], "Inherit (1 folder)"],
    ["an empty list", [], "Inherit (None)"],
    ["null", null, "Inherit (None)"],
  ])("labels Inherit for a %s default", (_name, value, label) => {
    setDefaultRoots(value);
    render(<WorkflowPropertiesPanel />);

    expect(openTrustedRoots()).toHaveTextContent(label);
  });

  it("starts Custom from the default folders, not the whole trusted list", () => {
    setDefaultRoots(["/agents/only"]);
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(openTrustedRoots());
    fireEvent.click(screen.getByRole("button", { name: /^Custom/ }));

    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        properties: expect.objectContaining({
          trustedExternalRoots: ["/agents/only"],
        }),
      })
    );
  });

  it.each([
    ["a list", ["/workflow/only"]],
    ["null", null],
  ])("sets %s as the default", (_name, roots) => {
    setDefaultRoots("all");
    useSettingsStore.getState().setWorkflowProperties({
      trustedExternalRoots: roots,
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    fireEvent.click(screen.getByRole("button", { name: /Set as default/i }));

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SET_AS_DEFAULT,
        property: "trustedExternalRoots",
        value: roots,
      })
    );
  });

  it.each([
    ["the workflow inherits", undefined, ["/agents/only"]],
    ["the list matches", ["/agents/only"], ["/agents/only"]],
    ["None matches", null, null],
  ])("hides Set as default when %s", (_name, roots, value) => {
    setDefaultRoots(value);
    useSettingsStore.getState().setWorkflowProperties({
      trustedExternalRoots: roots,
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));

    expect(
      screen.queryByRole("button", { name: /Set as default/i })
    ).not.toBeInTheDocument();
  });
});

describe("WorkflowPropertiesPanel variables", () => {
  beforeEach(() => {
    resetStores();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
  });

  afterEach(cleanup);

  it("renders variables loaded from the workflow", () => {
    useSettingsStore.getState().setWorkflowProperties({
      vars: { region: "us-east-1", retries: "3" },
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));

    expect(screen.getByLabelText("Name for region")).toHaveValue("region");
    expect(screen.getByLabelText("Value for region")).toHaveValue("us-east-1");
    expect(screen.getByLabelText("Name for retries")).toHaveValue("retries");
    expect(screen.getByLabelText("Value for retries")).toHaveValue("3");
  });

  it("posts a new variable through workflow-property updates", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));

    fireEvent.click(screen.getByRole("button", { name: "+ Add variable" }));
    const name = screen.getByLabelText("variable name");
    fireEvent.change(name, { target: { value: "region" } });
    fireEvent.blur(name);
    const value = screen.getByLabelText("Value for region");
    fireEvent.change(value, { target: { value: "us-east-1" } });
    fireEvent.blur(value);

    expect(postMessage).toHaveBeenLastCalledWith({
      type: "updateWorkflowProperty",
      property: "vars",
      value: { region: "us-east-1" },
    });
  });

  it("round-trips an edited variable value", () => {
    useSettingsStore.getState().setWorkflowProperties({
      vars: { region: "us-east-1" },
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
    const value = screen.getByLabelText("Value for region");
    fireEvent.change(value, { target: { value: "eu-west-1" } });
    fireEvent.blur(value);

    expect(useSettingsStore.getState().workflowProperties.vars).toEqual({
      region: "eu-west-1",
    });
    expect(postMessage).toHaveBeenLastCalledWith({
      type: "updateWorkflowProperty",
      property: "vars",
      value: { region: "eu-west-1" },
    });
  });

  it("opens the Definitions page and focuses a variable the editor asks to reveal", async () => {
    useSettingsStore.getState().setWorkflowProperties({
      vars: { region: "us-east-1", retries: "3" },
    });
    render(<WorkflowPropertiesPanel />);

    act(() => {
      useUiStore.getState().revealWorkflowVariable("retries", {
        mobile: false,
      });
    });

    await waitFor(() =>
      expect(screen.getByLabelText("Value for retries")).toHaveFocus()
    );
    expect(useUiStore.getState().workflowVariableRevealRequest).toBeNull();
  });

  it("adds an undefined variable with an empty value for the editor's quick fix", async () => {
    useSettingsStore.getState().setWorkflowProperties({
      vars: { region: "us-east-1" },
    });
    render(<WorkflowPropertiesPanel />);

    act(() => {
      defineWorkflowVariable({ postMessage }, "testvar");
      useUiStore.getState().revealWorkflowVariable("testvar", {
        mobile: false,
      });
    });

    expect(postMessage).toHaveBeenLastCalledWith({
      type: "updateWorkflowProperty",
      property: "vars",
      value: { region: "us-east-1", testvar: "" },
    });
    await waitFor(() =>
      expect(screen.getByLabelText("Value for testvar")).toHaveFocus()
    );
  });

  it("removes vars when every variable is cleared", () => {
    useSettingsStore.getState().setWorkflowProperties({
      vars: { region: "us-east-1" },
    });

    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete region" }));

    expect(useSettingsStore.getState().workflowProperties.vars).toBeUndefined();
    expect(postMessage).toHaveBeenLastCalledWith({
      type: "updateWorkflowProperty",
      property: "vars",
      value: undefined,
    });
  });
});

describe("WorkflowPropertiesPanel inherited defaults", () => {
  beforeEach(() => {
    resetStores();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
    useSettingsStore.getState().updateGlobalSetting("mcpServers", ["ctrlyoke"]);
    useSettingsStore
      .getState()
      .updateGlobalSetting("hooks", [
        { event: "postToolUse", command: "npm run format" },
      ]);
    useSettingsStore.getState().updateGlobalSetting("defaultPreCondition", {
      script: "test -f package.json",
      expected: "true",
    });
    useSettingsStore.getState().updateGlobalSetting("defaultEndCondition", {
      script: "npm test",
      expected: "true",
    });
  });

  afterEach(cleanup);

  it("shows global MCP, hooks, and condition defaults before a workflow override exists", () => {
    render(<WorkflowPropertiesPanel />);

    expect(screen.getByRole("tab", { name: "MCP" })).toHaveClass(
      "text-focus-border"
    );
    expect(screen.getByRole("tab", { name: "Hooks" })).toHaveClass(
      "text-focus-border"
    );
    expect(screen.getByRole("tab", { name: "Validation" })).toHaveClass(
      "text-focus-border"
    );

    fireEvent.click(screen.getByRole("tab", { name: "MCP" }));
    expect(screen.getByLabelText("ctrlyoke enabled")).toBeChecked();

    fireEvent.click(screen.getByRole("tab", { name: "Hooks" }));
    expect(screen.getByText("npm run format")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
    expect(
      screen.getByRole("button", { name: /Pre-Condition, property/ })
    ).toHaveTextContent("Custom");
    expect(
      screen.getByRole("button", { name: /End Condition, property/ })
    ).toHaveTextContent("Custom");
    expect(document.getElementById("settings-pre-script")).toHaveTextContent(
      "test -f package.json"
    );
    expect(document.getElementById("settings-end-script")).toHaveTextContent(
      "npm test"
    );
  });

  it("titles each page, with the MCP and Hooks titles replacing their field labels", () => {
    render(<WorkflowPropertiesPanel />);

    expect(
      screen.getByRole("heading", { level: 4, name: "Harness Setup" })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "MCP" }));
    expect(
      screen.getByRole("heading", { level: 4, name: "MCP Servers" })
    ).toBeInTheDocument();
    expect(screen.queryAllByText("MCP Servers")).toHaveLength(1);

    fireEvent.click(screen.getByRole("tab", { name: "Hooks" }));
    expect(
      screen.getByRole("heading", { level: 4, name: "Hooks" })
    ).toBeInTheDocument();
  });

  it("selects presets, retains dangling references and seeds custom conditions from defaults", () => {
    useSettingsStore.getState().updateWorkflowProperty("conditions", {
      verify: { usedAs: "endCondition", script: "npm test" },
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
    chooseCondition("End Condition", "verify");
    expect(useSettingsStore.getState().workflowProperties.endCondition).toEqual(
      { use: "verify" }
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        property: "endCondition",
        value: { use: "verify" },
      })
    );
    expect(screen.queryByText("Set as Default")).not.toBeInTheDocument();
    act(() =>
      useSettingsStore
        .getState()
        .updateWorkflowProperty("endCondition", { use: "missing" })
    );
    expect(
      screen.getByText(/Preset 'missing' isn't defined in this workflow/i)
    ).toBeInTheDocument();
    expect(useSettingsStore.getState().workflowProperties.endCondition).toEqual(
      { use: "missing" }
    );
    chooseCondition("End Condition", "Custom");
    expect(useSettingsStore.getState().workflowProperties.endCondition).toEqual(
      useSettingsStore.getState().globalSettings.defaultEndCondition
    );
  });

  it("hides Set as Default for a preset source on both conditions and shows it again for a differing custom one", () => {
    const customEnd = { script: "npm run other-end", expected: "true" };
    const customPre = { script: "npm run other-pre", expected: "true" };
    useSettingsStore.getState().setWorkflowProperties({
      conditions: {
        verify: { usedAs: "endCondition", script: "npm run verify" },
        gate: { usedAs: "preCondition", script: "npm run gate" },
      },
      endCondition: customEnd,
      preCondition: customPre,
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
    expect(screen.getAllByText("Set as Default")).toHaveLength(2);

    chooseCondition("End Condition", "verify");
    expect(screen.getAllByText("Set as Default")).toHaveLength(1);
    chooseCondition("Pre-Condition", "gate");
    expect(screen.queryByText("Set as Default")).not.toBeInTheDocument();

    chooseCondition("End Condition", "Custom");
    chooseCondition("Pre-Condition", "Custom");
    // Custom seeds from the settings default, so edit both to differ again.
    act(() => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty("endCondition", customEnd);
      useSettingsStore
        .getState()
        .updateWorkflowProperty("preCondition", customPre);
    });
    expect(screen.getAllByText("Set as Default")).toHaveLength(2);
  });

  it("offers Set as Default for a built-in preset the workflow holds unchanged", () => {
    const committed = { ...BUILT_IN_CONDITION_PRESETS.committed };
    useSettingsStore.getState().setWorkflowProperties({
      conditions: { committed },
      endCondition: { use: "committed" },
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
    fireEvent.click(screen.getByText("Set as Default"));
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SET_AS_DEFAULT,
        property: "endCondition",
        value: { use: "committed" },
      })
    );

    // Already the stored default: nothing to set.
    act(() =>
      useSettingsStore.getState().setGlobalSettings({
        ...useSettingsStore.getState().globalSettings,
        defaultEndConditionSetting: { use: "committed" },
      })
    );
    expect(screen.queryByText("Set as Default")).not.toBeInTheDocument();

    // An edited workflow copy means something else than the built-in.
    act(() =>
      useSettingsStore.getState().updateWorkflowProperty("conditions", {
        committed: { ...committed, script: "git diff --quiet" },
      })
    );
    act(() =>
      useSettingsStore.getState().setGlobalSettings({
        ...useSettingsStore.getState().globalSettings,
        defaultEndConditionSetting: null,
      })
    );
    expect(screen.queryByText("Set as Default")).not.toBeInTheDocument();
  });

  it("persists null to explicitly disable inherited conditions", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));

    chooseCondition("Pre-Condition", "None");
    chooseCondition("End Condition", "None");

    expect(useSettingsStore.getState().workflowProperties).toMatchObject({
      preCondition: null,
      endCondition: null,
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: "updateWorkflowProperty",
      property: "preCondition",
      value: null,
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: "updateWorkflowProperty",
      property: "endCondition",
      value: null,
    });
  });

  it("marks Validation when only a global pre-condition is configured", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("defaultEndCondition", null);

    render(<WorkflowPropertiesPanel />);

    expect(screen.getByRole("tab", { name: "Validation" })).toHaveClass(
      "text-focus-border"
    );
  });
});

describe("WorkflowPropertiesPanel execution mode", () => {
  beforeEach(() => {
    resetStores();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
  });

  afterEach(cleanup);

  it("renders the effective value and posts workflow overrides", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("executionMode", EXECUTION_MODES.HEADLESS);

    render(<WorkflowPropertiesPanel />);

    const executionMode = screen.getByRole("button", {
      name: /^Execution Mode/,
    });
    expect(executionMode).toHaveTextContent("Headless");
    expect(screen.queryByRole("button", { name: /Set as Default/ })).toBeNull();

    fireEvent.click(executionMode);
    fireEvent.click(screen.getByRole("button", { name: /^Interactive,/ }));

    expect(useSettingsStore.getState().workflowProperties.executionMode).toBe(
      EXECUTION_MODES.INTERACTIVE
    );
    expect(postMessage).toHaveBeenCalledWith({
      type: "updateWorkflowProperty",
      property: "executionMode",
      value: EXECUTION_MODES.INTERACTIVE,
    });
  });

  it("shows Set as Default only when the workflow value differs from global", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("executionMode", EXECUTION_MODES.HEADLESS);

    useSettingsStore
      .getState()
      .updateWorkflowProperty("executionMode", EXECUTION_MODES.INTERACTIVE);

    render(<WorkflowPropertiesPanel />);
    expect(
      screen.getByRole("button", { name: /Set as Default/ })
    ).toBeInTheDocument();
  });
});

describe("WorkflowPropertiesPanel worktree authoring", () => {
  beforeEach(() => {
    resetStores();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
  });

  afterEach(cleanup);

  function chooseWorktreeMode(label: string): void {
    fireEvent.click(
      screen.getByRole("button", { name: /^Worktree, property worktree/ })
    );
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`^${label}`) })
    );
  }

  it("renders None as one control and keeps the prompt drawer free of worktree", async () => {
    render(<WorkflowPropertiesPanel />);

    expect(
      screen.getByRole("button", { name: /^Worktree, property worktree/ })
    ).toHaveTextContent("None");
    expect(screen.queryByLabelText("Worktree branch")).not.toBeInTheDocument();
    expect(screen.getByText("Worktree", { selector: "label" })).toHaveAttribute(
      "title",
      expect.stringContaining("property: worktree")
    );
  });

  it("reveals only Named fields and seeds them from the settings default", () => {
    useSettingsStore.getState().updateGlobalSetting("worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "ui-work",
      directory: "long-lived-dir",
      base: "main",
      setup: "npm ci",
    });

    render(<WorkflowPropertiesPanel />);
    chooseWorktreeMode("Named");

    expect(screen.getByLabelText("Worktree branch")).toHaveTextContent(
      "ui-work"
    );
    expect(screen.getByLabelText("Worktree directory")).toHaveTextContent(
      "long-lived-dir"
    );
    expect(screen.getByLabelText("Worktree base")).toHaveTextContent("main");
    expect(screen.getByLabelText("Worktree setup")).toHaveTextContent("npm ci");
    expect(screen.queryByText(/Keep directory/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Merge on done/i)).not.toBeInTheDocument();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "updateWorkflowProperties",
        properties: {
          worktree: {
            mode: WORKTREE_MODES.NAMED,
            branch: "ui-work",
            directory: "long-lived-dir",
            base: "main",
            setup: "npm ci",
          },
        },
      })
    );
  });

  it("authors a named directory through its completion editor and omits an empty directory", () => {
    useSettingsStore.getState().updateGlobalSetting("worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "feature",
    });
    render(<WorkflowPropertiesPanel />);
    chooseWorktreeMode("Named");

    const directory = screen.getByLabelText("Worktree directory");
    expect(directory).toHaveAttribute("contenteditable", "true");
    const view = EditorView.findFromDOM(directory);
    if (!view) throw new Error("Directory CodeMirror view was not rendered");
    const setDirectory = (value: string) => {
      act(() => {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: value },
        });
      });
      fireEvent.blur(directory);
    };

    setDirectory("linked-dir");
    expect(
      useSettingsStore.getState().workflowProperties.worktree
    ).toMatchObject({ directory: "linked-dir" });

    setDirectory("");
    expect(
      useSettingsStore.getState().workflowProperties.worktree
    ).not.toHaveProperty("directory");
  });

  it("reveals Managed base/setup/keep/merge, seeds them from defaults, and explains undo", () => {
    useSettingsStore.getState().updateGlobalSetting("worktree", {
      mode: WORKTREE_MODES.MANAGED,
      base: "main",
      setup: "npm ci",
      keep: true,
      merge: true,
    });

    render(<WorkflowPropertiesPanel />);
    chooseWorktreeMode("Managed");

    expect(screen.getByLabelText("Worktree base")).toHaveTextContent("main");
    expect(screen.getByLabelText("Worktree setup")).toHaveTextContent("npm ci");
    expect(screen.getByText("Setup", { selector: "span" })).toHaveAttribute(
      "title",
      expect.stringContaining("after creating a managed worktree")
    );
    expect(screen.getByLabelText("Keep directory")).toBeChecked();
    expect(screen.getByLabelText("Merge")).toBeChecked();
    expect(screen.queryByLabelText("Worktree branch")).not.toBeInTheDocument();
    expect(
      screen.getByText("Keep directory", { selector: "label" })
    ).toHaveAttribute(
      "title",
      expect.stringContaining("property: worktree.keep")
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "updateWorkflowProperties",
        properties: {
          worktree: {
            mode: WORKTREE_MODES.MANAGED,
            base: "main",
            setup: "npm ci",
            keep: true,
            merge: true,
          },
        },
      })
    );
  });

  /** Replace a CodeMirror field's text and commit it with a blur. */
  function setCodeMirrorField(label: string, value: string): void {
    const field = screen.getByLabelText(label);
    const view = EditorView.findFromDOM(field);
    if (!view) throw new Error(`${label} CodeMirror view was not rendered`);
    act(() => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
      });
    });
    fireEvent.blur(field);
  }

  function lastPostedWorktree(): unknown {
    const updates = postMessage.mock.calls
      .map(([message]) => message as Record<string, unknown>)
      .filter(
        (message) =>
          message.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES ||
          (message.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY &&
            message.property === "worktree")
      );
    const posted = updates[updates.length - 1];
    if (!posted) throw new Error("No worktree update was posted");
    return posted.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY
      ? posted.value
      : (posted.properties as { worktree: unknown }).worktree;
  }

  it("never posts an empty base or setup for a Managed worktree with no defaults", () => {
    // `resetSettings` keeps an earlier case's global worktree default.
    useSettingsStore.getState().updateGlobalSetting("worktree", false);
    render(<WorkflowPropertiesPanel />);
    chooseWorktreeMode("Managed");
    const managed = { mode: WORKTREE_MODES.MANAGED, merge: false, keep: false };
    expect(lastPostedWorktree()).toEqual(managed);

    fireEvent.click(screen.getByRole("checkbox", { name: "Keep directory" }));
    expect(lastPostedWorktree()).toEqual({ ...managed, keep: true });
    fireEvent.click(screen.getByRole("checkbox", { name: "Merge" }));
    const toggled = { ...managed, keep: true, merge: true };
    expect(lastPostedWorktree()).toEqual(toggled);
    expect(useSettingsStore.getState().workflowProperties.worktree).toEqual(
      toggled
    );

    setCodeMirrorField("Worktree base", "main");
    expect(lastPostedWorktree()).toEqual({ ...toggled, base: "main" });
    setCodeMirrorField("Worktree base", "");
    expect(lastPostedWorktree()).toEqual(toggled);
    setCodeMirrorField("Worktree setup", "  ");
    expect(lastPostedWorktree()).toEqual(toggled);
  });

  it("never posts an empty base, setup or directory for a Named worktree", () => {
    useSettingsStore.getState().updateGlobalSetting("worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "feature",
    });
    render(<WorkflowPropertiesPanel />);
    chooseWorktreeMode("Named");
    const named = { mode: WORKTREE_MODES.NAMED, branch: "feature" };
    expect(lastPostedWorktree()).toEqual(named);

    setCodeMirrorField("Worktree base", "main");
    expect(lastPostedWorktree()).toEqual({ ...named, base: "main" });
    setCodeMirrorField("Worktree base", "");
    expect(lastPostedWorktree()).toEqual(named);
  });

  it("keeps worktree setup single-line and blurs on Enter", async () => {
    const user = userEvent.setup();
    useSettingsStore.getState().updateGlobalSetting("worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "ui-work",
      base: "main",
      setup: "npm ci",
    });

    render(<WorkflowPropertiesPanel />);
    chooseWorktreeMode("Named");

    const setup = screen.getByLabelText("Worktree setup");
    expect(screen.getByText("Setup", { selector: "span" })).toHaveAttribute(
      "title",
      expect.stringContaining("at the start of every run")
    );
    await user.click(setup);
    await user.keyboard("{Enter}");

    expect(setup).toHaveTextContent("npm ci");
    expect(setup).not.toHaveTextContent("\n");
    expect(setup).not.toHaveFocus();
  });

  // `<label for>` can only target a labelable element; one aimed at a
  // CodeMirror editor's contenteditable is what Chrome reports as "Incorrect
  // use of <label for=FORM_ELEMENT>" (Additional Args, the tool lists, and
  // the worktree fields all did).
  it("points every label for= at a labelable form control", () => {
    useSettingsStore.getState().updateGlobalSetting("worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "ui-work",
    });

    const { container } = render(<WorkflowPropertiesPanel />);
    chooseWorktreeMode("Named");

    const labels = [...container.querySelectorAll("label[for]")];
    expect(labels.length).toBeGreaterThan(0);
    const unlabelable = labels
      .map((label) => label.getAttribute("for") ?? "")
      .filter((id) => {
        const target = document.getElementById(id);
        return !target?.matches("input, select, textarea, button");
      });
    expect(unlabelable).toEqual([]);
  });

  it("surfaces an empty named branch as a field diagnostic", () => {
    useSettingsStore.getState().updateWorkflowProperty("worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "",
    });

    render(<WorkflowPropertiesPanel />);

    expect(
      screen.getByText("Branch is required for named worktree mode.")
    ).toBeInTheDocument();
    const branch = screen.getByLabelText("Worktree branch");
    expect(branch.parentElement?.parentElement?.parentElement).toHaveClass(
      "border-input-error-border"
    );
  });

  it("commits branch edits on blur and links its diagnostic", () => {
    useSettingsStore.getState().updateWorkflowProperty("worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "",
    });

    render(<WorkflowPropertiesPanel />);

    const branch = screen.getByLabelText("Worktree branch");
    expect(branch).toHaveAttribute(
      "aria-describedby",
      "settings-worktree-branch-diagnostic"
    );
    expect(
      screen.getByText("Branch is required for named worktree mode.")
    ).toBeInTheDocument();

    const view = EditorView.findFromDOM(branch);
    if (!view) throw new Error("Branch CodeMirror view was not rendered");
    act(() => {
      view.dispatch({
        changes: {
          from: 0,
          to: view.state.doc.length,
          insert: "feature/new",
        },
      });
    });
    fireEvent.blur(branch);

    expect(
      useSettingsStore.getState().workflowProperties.worktree
    ).toMatchObject({
      mode: WORKTREE_MODES.NAMED,
      branch: "feature/new",
    });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "updateWorkflowProperty",
        property: "worktree",
        value: expect.objectContaining({
          mode: WORKTREE_MODES.NAMED,
          branch: "feature/new",
        }),
      })
    );
  });

  it("records a mode change and its seeded fields as one undo entry", () => {
    useSettingsStore.getState().updateGlobalSetting("worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "ui-work",
      base: "main",
      setup: "npm ci",
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.yaml",
      workflowName: "Workflow",
      steps: [],
    });

    render(<WorkflowPropertiesPanel />);
    chooseWorktreeMode("Named");

    expect(useWorkflowStore.temporal.getState().pastStates).toHaveLength(1);
  });

  it("treats absent, false, and none as the same default", () => {
    useSettingsStore.getState().updateGlobalSetting("worktree", false);
    useSettingsStore.getState().updateWorkflowProperty("worktree", false);
    render(<WorkflowPropertiesPanel />);

    const worktreeField = screen.getByRole("button", {
      name: /^Worktree, property worktree/,
    }).parentElement?.parentElement;
    expect(
      within(worktreeField as HTMLElement).queryByRole("button", {
        name: /Set as Default/,
      })
    ).toBeNull();
  });

  it("resets worktree together with the other workflow properties", () => {
    useSettingsStore.getState().updateGlobalSetting("worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "default-branch",
    });
    useSettingsStore.getState().updateWorkflowProperty("worktree", false);
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to defaults" })
    );

    expect(useSettingsStore.getState().workflowProperties.worktree).toEqual({
      mode: WORKTREE_MODES.NAMED,
      branch: "default-branch",
      base: undefined,
      setup: undefined,
    });
  });

  it("returns every workflow property to its default", () => {
    // `Required<>` makes this a compile-time inventory: a property added to
    // WorkflowProperties without an entry here fails typecheck, so the reset
    // covers every panel control by construction.
    const overrides: Required<EditableWorkflowProperties> = {
      maxSteps: 7,
      usageGuard: { pauseAtPercentUsed: 90 },
      harness: HARNESS_IDS.CODEX_CLI,
      model: "custom-model",
      executionMode: EXECUTION_MODES.HEADLESS,
      agent: "custom-agent",
      skills: ["custom-skill"],
      secrets: ["CUSTOM_SECRET"],
      vars: { name: "value" },
      resumeSession: true,
      sessionId: "session-123",
      mcpServers: ["custom-server"],
      hooks: [{ event: HOOK_EVENT_NAMES.STOP, command: "echo done" }],
      errorBehavior: { onError: CONDITION_ACTIONS.CONTINUE },
      endCondition: { script: "exit 0" },
      preCondition: { script: "exit 0" },
      priorContext: PRIOR_CONTEXT_KEYWORDS.ALL,
      priorContextDetail: PRIOR_CONTEXT_DETAILS.SUMMARY,
      additionalArgs: "--custom",
      toolPermissions: { mode: PERMISSION_MODES.CUSTOM },
      sandbox: true,
      sandboxMode: "read-only",
      reasoningEffort: "high",
      worktree: { mode: WORKTREE_MODES.NAMED, branch: "custom" },
      trustedExternalRoots: ["/custom/root"],
      worktreePresets: { lane: { mode: "managed" } },
      conditions: {
        committed: { usedAs: "endCondition", script: "git status --porcelain" },
      },
    };
    const global = useSettingsStore.getState().globalSettings;
    const expected: Record<keyof EditableWorkflowProperties, unknown> = {
      maxSteps: global.maxSteps,
      usageGuard: undefined,
      harness: global.harness,
      model: global.harnessDefaultModels[global.harness],
      executionMode: global.executionMode,
      agent: global.agent,
      skills: global.skills,
      secrets: global.secrets,
      vars: undefined,
      resumeSession: global.resumeSession,
      sessionId: "",
      mcpServers: global.mcpServers,
      hooks: global.hooks,
      errorBehavior: global.defaultErrorBehavior,
      endCondition: global.defaultEndCondition,
      preCondition: global.defaultPreCondition,
      priorContext: global.priorContext,
      priorContextDetail: undefined,
      additionalArgs: "",
      toolPermissions: global.toolPermissions,
      sandbox: undefined,
      sandboxMode: undefined,
      reasoningEffort: undefined,
      worktree: global.worktree,
      trustedExternalRoots: undefined,
      conditions: {},
      worktreePresets: {},
    };
    useSettingsStore.getState().setWorkflowProperties({ ...overrides });
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to defaults" })
    );

    const properties = useSettingsStore.getState().workflowProperties;
    for (const key of Object.keys(
      overrides
    ) as (keyof EditableWorkflowProperties)[]) {
      expect(properties[key], key).toEqual(expected[key]);
    }

    // Controls holding local state must follow the store back to default.
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    expect(screen.getByRole("button", { name: "Sandbox" })).toHaveTextContent(
      "Inherit"
    );
    expect(
      screen.getByRole("button", { name: /^Trusted External Roots/ })
    ).toHaveTextContent("Inherit");
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
    expect(
      screen.getByRole("button", { name: /property maxSteps/ })
    ).toHaveTextContent("Custom");
    expect(screen.getByLabelText(/^Max Steps Custom/)).toHaveValue(
      String(global.maxSteps)
    );
  });

  it("shows sandbox mode only when the sandbox resolves to On, and groups permissions after containment", () => {
    const mode = () => screen.queryByRole("button", { name: /^Sandbox mode/ });
    useSettingsStore.setState((state) => ({
      globalSettings: { ...state.globalSettings, sandbox: false },
    }));
    const { unmount } = render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    expect(mode()).not.toBeInTheDocument();

    const roots = screen.getByRole("button", {
      name: /^Trusted External Roots/,
    });
    const permissionMode = screen.getByRole("button", {
      name: /^Tool Permission Mode/,
    });
    expect(
      roots.compareDocumentPosition(permissionMode) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    unmount();

    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.yaml",
      workflowName: "Sandboxed step",
      steps: [{ prompt: "build", sandbox: true }],
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    expect(mode()).toBeInTheDocument();
    cleanup();

    useWorkflowStore.getState().resetWorkflow();
    useSettingsStore
      .getState()
      .updateWorkflowProperty("sandboxMode", "read-only");
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    expect(mode()).toBeInTheDocument();
    cleanup();

    useSettingsStore
      .getState()
      .updateWorkflowProperty("sandboxMode", undefined);

    useSettingsStore.setState((state) => ({
      globalSettings: { ...state.globalSettings, sandbox: true },
    }));
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Permissions" }));
    expect(mode()).toBeInTheDocument();
    useSettingsStore.setState((state) => ({
      globalSettings: { ...state.globalSettings, sandbox: false },
    }));
  });

  it("keeps reset and collapse as sibling controls", () => {
    render(<WorkflowPropertiesPanel />);

    const collapseButton = screen.getByRole("button", {
      name: "Collapse workflow properties",
    });
    const resetButton = screen.getByRole("button", {
      name: "Reset all to defaults",
    });

    expect(collapseButton).not.toContainElement(resetButton);
  });
});

describe("WorkflowPropertiesPanel root reset keeps referenced presets", () => {
  beforeEach(() => {
    resetStores();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
    useSettingsStore.getState().updateGlobalSetting("conditionPresets", {
      seeded: { usedAs: "endCondition", script: "seeded" },
    });
    useSettingsStore
      .getState()
      .updateGlobalSetting("defaultConditions", ["seeded"]);
  });

  afterEach(cleanup);

  const conditions = () =>
    useSettingsStore.getState().workflowProperties.conditions;
  const resetAll = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to defaults" })
    );

  it("keeps an edited preset a step references, reseeds defaults and drops an unreferenced one", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.yaml",
      workflowName: "Workflow",
      steps: [{ prompt: "build", endCondition: { use: "verify" } }],
    });
    useSettingsStore.getState().setWorkflowProperties({
      conditions: {
        verify: { usedAs: "endCondition", script: "edited verify" },
        unused: { usedAs: "endCondition", script: "unused" },
      },
    });
    render(<WorkflowPropertiesPanel />);
    resetAll();
    expect(conditions()).toEqual({
      seeded: { usedAs: "endCondition", script: "seeded" },
      verify: { usedAs: "endCondition", script: "edited verify" },
    });
  });

  it("keeps a step preset a linked step refers to and drops an unreferenced one", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.yaml",
      workflowName: "Workflow",
      steps: [
        {
          prompt: "Add a changelog entry",
          presetLink: { preset: "changelog", fingerprint: "f" },
        } as never,
      ],
    });
    useSettingsStore.getState().setWorkflowProperties({
      stepPresets: {
        changelog: { step: { prompt: "Add a changelog entry" } },
        unused: { step: { prompt: "unused" } },
      },
    });
    render(<WorkflowPropertiesPanel />);
    resetAll();
    expect(
      Object.keys(
        useSettingsStore.getState().workflowProperties.stepPresets ?? {}
      )
    ).toContain("changelog");
    expect(
      Object.keys(
        useSettingsStore.getState().workflowProperties.stepPresets ?? {}
      )
    ).not.toContain("unused");
  });

  it("keeps an edited preset only the root end condition references", () => {
    useSettingsStore.getState().setWorkflowProperties({
      endCondition: { use: "verify" },
      conditions: {
        verify: { usedAs: "endCondition", script: "edited verify" },
        unused: { usedAs: "endCondition", script: "unused" },
      },
    });
    render(<WorkflowPropertiesPanel />);
    resetAll();
    expect(conditions()).toEqual({
      seeded: { usedAs: "endCondition", script: "seeded" },
      verify: { usedAs: "endCondition", script: "edited verify" },
    });
  });
});

describe("WorkflowPropertiesPanel picker shortcuts", () => {
  beforeEach(() => {
    // A shortcut request expires PICKER_SHORTCUT_REQUEST_TTL_MS after the
    // press, and the picker only claims it once the panel around it mounts.
    // Under a loaded full `npm test` that mount has taken longer than the TTL,
    // so the request was dropped and no wait could open the listbox. Freeze
    // Date (only Date — timers stay real for findBy/waitFor) so it can't age.
    vi.useFakeTimers({ toFake: ["Date"] });
    resetStores();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  function press(target: PickerShortcutTarget) {
    act(() => {
      useUiStore.getState().requestPickerShortcut(target, { mobile: false });
    });
  }

  it("expands a collapsed panel and opens the harness picker", async () => {
    useUiStore.setState({ settingsCollapsed: true });
    render(<WorkflowPropertiesPanel />);
    expect(screen.queryByRole("tab", { name: "Harness" })).toBeNull();

    press(PICKER_SHORTCUT_TARGETS.WORKFLOW_HARNESS);

    // Mounting the whole expanded panel has outrun findByRole's 1s default
    // under a full `npm test`.
    const listbox = await screen.findByRole("listbox", {}, { timeout: 5000 });
    expect(listbox).toHaveAttribute("id", "settings-harness-listbox");
    await waitFor(() => expect(listbox).toHaveFocus());
  });

  it("switches to the Harness page for the resume-session picker", async () => {
    useUiStore.setState({
      workflowPropertiesActivePage: DRAWER_PAGES.DEFINITIONS,
    });
    render(<WorkflowPropertiesPanel />);
    expect(screen.getByRole("tab", { name: "Definitions" })).toHaveAttribute(
      "aria-selected",
      "true"
    );

    press(PICKER_SHORTCUT_TARGETS.WORKFLOW_RESUME);
    expect(screen.getByRole("tab", { name: "Harness" })).toHaveAttribute(
      "aria-selected",
      "true"
    );

    const listbox = await screen.findByRole("listbox");
    expect(listbox).toHaveAttribute("id", "settings-resume-session-listbox");
    await waitFor(() => expect(listbox).toHaveFocus());

    fireEvent.keyDown(listbox, { key: "ArrowDown" });
    fireEvent.keyDown(listbox, { key: "Enter" });

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES,
      })
    );
  });
});

describe("WorkflowPropertiesPanel collapsed bar harness icon", () => {
  beforeEach(() => {
    resetStores();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
    useUiStore.setState({ settingsCollapsed: true });
  });

  afterEach(cleanup);

  function collapsedBar(): HTMLElement {
    return screen.getByRole("button", { name: /^Workflow Properties: / });
  }

  it("names the workflow's own harness on the collapsed bar", () => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.CODEX_CLI);
    render(<WorkflowPropertiesPanel />);

    expect(collapsedBar()).toHaveAccessibleName("Workflow Properties: Codex");
    expect(collapsedBar().lastElementChild).toHaveAttribute(
      "src",
      harnessIconSrc(HARNESS_IDS.CODEX_CLI)
    );
  });

  it("falls back to the settings default and follows harness changes", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("harness", HARNESS_IDS.CLAUDE_CLI);
    render(<WorkflowPropertiesPanel />);
    expect(collapsedBar()).toHaveAccessibleName(
      "Workflow Properties: Claude Code"
    );

    act(() => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty("harness", HARNESS_IDS.CODEX_CLI);
    });

    expect(collapsedBar()).toHaveAccessibleName("Workflow Properties: Codex");
    expect(collapsedBar().lastElementChild).toHaveAttribute(
      "src",
      harnessIconSrc(HARNESS_IDS.CODEX_CLI)
    );
  });
});
