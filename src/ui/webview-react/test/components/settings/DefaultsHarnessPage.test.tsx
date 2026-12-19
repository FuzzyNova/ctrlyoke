import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DefaultsHarnessPage } from "@components/settings/defaults/DefaultsHarnessPage";
import { SETTING_SCOPES } from "@/types/messages";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import {
  HARNESS_IDS,
  WORKTREE_KEEP_HELP_TEXT,
  WORKTREE_MODES,
} from "@root/types/DashboardConstants";
import { SCHEMA_DESCRIPTIONS } from "@root/types/generated/SchemaDescriptions";

function createSettings(
  sources: Record<string, "user" | "workspace" | "default"> = {}
): FullGlobalSettings {
  return {
    settings: CTRLYOKE_SETTINGS_DEFAULTS,
    sources,
    isMultiRoot: false,
  };
}

describe("DefaultsHarnessPage execution defaults", () => {
  it("renders the execution mode row and writes the new setting path", async () => {
    const onUpdate = vi.fn();
    const user = userEvent.setup();

    render(
      <DefaultsHarnessPage
        settings={createSettings()}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );

    expect(screen.getByText("Execution Defaults")).toBeInTheDocument();
    expect(
      screen.getByText(/Pre\/end-condition scripts always run headless/i)
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: /^Interactive, property defaults\.executionMode/,
      })
    );
    await user.click(screen.getByRole("button", { name: /^Headless/ }));

    expect(onUpdate).toHaveBeenCalledWith("defaults.executionMode", "headless");
  });

  it("has no single reasoning effort default under Execution Defaults", () => {
    render(
      <DefaultsHarnessPage
        settings={createSettings()}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={() => {}}
        onReset={() => {}}
      />
    );
    expect(
      screen.queryByRole("button", {
        name: /property defaults\.reasoningEffort,/,
      })
    ).toBeNull();
  });

  it("offers an effort default per harness, after its model, and writes it", async () => {
    const onUpdate = vi.fn();
    const user = userEvent.setup();
    render(
      <DefaultsHarnessPage
        settings={createSettings()}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );

    const effortFor = (harness: string) =>
      screen.getByRole("button", {
        name: new RegExp(
          `^None \\(harness default\\), property defaults\\.reasoningEfforts\\.${harness}`
        ),
      });
    const codex = effortFor(HARNESS_IDS.CODEX_CLI);
    const codexModel = document.getElementById(
      `model-${HARNESS_IDS.CODEX_CLI}`
    );
    const codexArgs = document.getElementById(
      `extra-args-${HARNESS_IDS.CODEX_CLI}`
    );
    expect(codexModel).not.toBeNull();
    expect(codexArgs).not.toBeNull();
    expect(
      codexModel!.compareDocumentPosition(codex) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      codex.compareDocumentPosition(codexArgs!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    await user.click(codex);
    await user.click(screen.getByRole("button", { name: /^No reasoning/ }));
    expect(onUpdate).toHaveBeenLastCalledWith(
      `defaults.reasoningEfforts.${HARNESS_IDS.CODEX_CLI}`,
      "none"
    );

    await user.click(effortFor(HARNESS_IDS.CLAUDE_CLI));
    await user.click(screen.getByRole("button", { name: /^High(,|$)/ }));
    expect(onUpdate).toHaveBeenLastCalledWith(
      `defaults.reasoningEfforts.${HARNESS_IDS.CLAUDE_CLI}`,
      "high"
    );
  });

  it("writes None as null and offers no Inherit", async () => {
    const onUpdate = vi.fn();
    const user = userEvent.setup();
    const settings = structuredClone(createSettings());
    settings.settings.defaults.reasoningEfforts = {
      [HARNESS_IDS.CLAUDE_CLI]: "high",
    };
    render(
      <DefaultsHarnessPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );

    await user.click(
      screen.getByRole("button", {
        name: new RegExp(
          `^High, property defaults\\.reasoningEfforts\\.${HARNESS_IDS.CLAUDE_CLI}`
        ),
      })
    );
    expect(screen.queryByRole("button", { name: /^Inherit/ })).toBeNull();
    // The open list's entry, not another harness's closed trigger.
    const noneOption = screen
      .getAllByRole("button", { name: /^None \(harness default\)/ })
      .find((button) => !button.hasAttribute("aria-haspopup"));
    expect(noneOption).toBeDefined();
    await user.click(noneOption!);
    expect(onUpdate).toHaveBeenLastCalledWith(
      `defaults.reasoningEfforts.${HARNESS_IDS.CLAUDE_CLI}`,
      null
    );
  });

  it("shows a stored default outside the known levels", () => {
    const settings = structuredClone(createSettings());
    settings.settings.defaults.reasoningEfforts = {
      [HARNESS_IDS.QWEN_CLI]: "turbo",
    };
    render(
      <DefaultsHarnessPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={() => {}}
        onReset={() => {}}
      />
    );
    expect(
      screen.getByRole("button", {
        name: new RegExp(
          `^turbo.*, property defaults\\.reasoningEfforts\\.${HARNESS_IDS.QWEN_CLI}`
        ),
      })
    ).toBeInTheDocument();
  });

  it("renders progressive Named worktree defaults with scoped paths", () => {
    const onUpdate = vi.fn();
    const settings = createSettings();
    settings.settings.defaults.worktree = {
      mode: WORKTREE_MODES.NAMED,
      branch: "settings-branch",
      base: "main",
      setup: "npm ci",
    };

    render(
      <DefaultsHarnessPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );

    expect(screen.getByText("Worktree Defaults")).toBeInTheDocument();
    expect(
      screen.getByText(SCHEMA_DESCRIPTIONS["defaults.worktree"])
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Worktree branch")).toHaveTextContent(
      "settings-branch"
    );
    expect(screen.getByLabelText("Worktree base")).toHaveTextContent("main");
    expect(screen.getByLabelText("Worktree setup")).toHaveTextContent("npm ci");
  });

  it("commits worktree text fields on blur, not on every keystroke", async () => {
    const onUpdate = vi.fn();
    const settings = createSettings();
    settings.settings.defaults.worktree = {
      mode: WORKTREE_MODES.NAMED,
      branch: "",
    };

    render(
      <DefaultsHarnessPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );

    const branch = screen.getByLabelText("Worktree branch");
    const view = EditorView.findFromDOM(branch);
    if (!view) throw new Error("Branch editor was not rendered");
    act(() =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: "feature" },
      })
    );
    expect(onUpdate).not.toHaveBeenCalled();
    fireEvent.blur(branch);
    expect(onUpdate).toHaveBeenCalledOnce();
    expect(onUpdate).toHaveBeenCalledWith("defaults.worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "feature",
    });
  });

  it("round trips directory defaults and omits the key when cleared", async () => {
    const onUpdate = vi.fn();
    const settings = createSettings();
    settings.settings.defaults.worktree = {
      mode: WORKTREE_MODES.NAMED,
      branch: "feature",
      directory: "shared-dir",
    };
    render(
      <DefaultsHarnessPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );
    const directory = screen.getByLabelText("Worktree directory");
    expect(directory).toHaveAttribute("contenteditable", "true");
    expect(directory).toHaveTextContent("shared-dir");
    const view = EditorView.findFromDOM(directory);
    if (!view) throw new Error("Directory CodeMirror view was not rendered");
    act(() => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: "" },
      });
    });
    fireEvent.blur(directory);
    expect(onUpdate).toHaveBeenLastCalledWith("defaults.worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "feature",
    });
  });

  it("writes false when the None worktree default is selected", async () => {
    const onUpdate = vi.fn();
    const user = userEvent.setup();

    render(
      <DefaultsHarnessPage
        settings={createSettings()}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );

    await user.click(
      screen.getByRole("button", {
        name: /^Worktree mode/,
      })
    );
    await user.click(
      screen.getByRole("button", {
        name: /^Named/,
      })
    );
    await user.click(
      screen.getByRole("button", {
        name: /^Worktree mode/,
      })
    );
    await user.click(
      within(screen.getByRole("listbox")).getByRole("button", {
        name: /^None/,
      })
    );

    expect(onUpdate).toHaveBeenLastCalledWith("defaults.worktree", false);
  });

  it("renders progressive Managed worktree defaults with keep, merge, and the live-checkout warning", async () => {
    const onUpdate = vi.fn();
    const user = userEvent.setup();
    const settings = createSettings();
    settings.settings.defaults.worktree = {
      mode: WORKTREE_MODES.MANAGED,
      base: "main",
      setup: "npm ci",
      keep: true,
      merge: true,
    };

    render(
      <DefaultsHarnessPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );

    expect(screen.getByLabelText("Worktree base")).toHaveTextContent("main");
    expect(screen.getByLabelText("Worktree setup")).toHaveTextContent("npm ci");
    expect(screen.getByLabelText("Keep directory")).toBeChecked();
    expect(screen.getByLabelText("Merge")).toBeChecked();
    expect(screen.getByText(WORKTREE_KEEP_HELP_TEXT)).toBeInTheDocument();
    expect(
      screen.getByText(
        /merges the managed branch into the working checkout after every run/i
      )
    ).toBeInTheDocument();

    await user.click(screen.getByLabelText("Keep directory"));
    expect(onUpdate).toHaveBeenCalledWith("defaults.worktree", {
      mode: WORKTREE_MODES.MANAGED,
      base: "main",
      setup: "npm ci",
      keep: false,
      merge: true,
    });

    await user.click(screen.getByLabelText("Merge"));
    expect(onUpdate).toHaveBeenCalledWith("defaults.worktree", {
      mode: WORKTREE_MODES.MANAGED,
      base: "main",
      setup: "npm ci",
      keep: true,
      merge: false,
    });
  });

  it("shows the active-scope reset affordance", async () => {
    const onReset = vi.fn();
    const user = userEvent.setup();

    render(
      <DefaultsHarnessPage
        settings={createSettings({ "defaults.executionMode": "workspace" })}
        activeScope={SETTING_SCOPES.WORKSPACE}
        onUpdate={() => {}}
        onReset={onReset}
      />
    );

    const resetButton = screen.getByRole("button", {
      name: "Reset Execution mode",
    });
    expect(resetButton).toBeEnabled();

    await user.click(resetButton);

    expect(onReset).toHaveBeenCalledWith("defaults.executionMode");
  });
});

describe("worktree preset default", () => {
  it("writes a selected preset reference and offers its summary and customization", async () => {
    const onUpdate = vi.fn();
    const settings = createSettings();
    settings.settings = {
      ...settings.settings,
      worktreePresets: {
        docs: { mode: WORKTREE_MODES.NAMED, branch: "agent/docs" },
      },
      defaults: { ...settings.settings.defaults, worktree: false },
    };
    const { rerender } = render(
      <DefaultsHarnessPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /^Worktree mode/ })
    );
    await userEvent.click(screen.getByRole("button", { name: /^docs/ }));
    expect(onUpdate).toHaveBeenCalledWith("defaults.worktree", { use: "docs" });
    settings.settings = {
      ...settings.settings,
      defaults: { ...settings.settings.defaults, worktree: { use: "docs" } },
    };
    rerender(
      <DefaultsHarnessPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => {}}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /Customize/ }));
    expect(onUpdate).toHaveBeenLastCalledWith("defaults.worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "agent/docs",
    });
  });
});
