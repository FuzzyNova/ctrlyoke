import { afterEach, describe, it, expect, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { HarnessDropdown } from "@components/shared/HarnessDropdown";
import {
  HARNESS_DISPLAY_ORDER,
  INHERIT_DEFAULT_OPTION,
  PICKER_SHORTCUT_TARGETS,
  type PickerShortcutTarget,
  HARNESS_IDS,
  HARNESS_QUOTA_SOURCES,
  HARNESS_USAGE_CONFIDENCE,
  HARNESS_USAGE_UNITS,
  HARNESS_USAGE_WINDOW_KINDS,
  HARNESS_STATUS_STRINGS,
  HARNESS_VERSION_STATUSES,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import { HarnessPreflightPanel } from "@components/layout/HarnessPreflightPanel";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useHarnessUsageStore } from "@store/harnessUsageStore";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import { STATUS_LINE_USAGE_DIRECTIONS } from "@root/utils/StatuslineFormat";

const originalHarnessStatus = useSettingsStore.getState().harnessStatus;
const originalFullGlobalSettings =
  useSettingsStore.getState().fullGlobalSettings;
const { notifyUserMock } = vi.hoisted(() => ({ notifyUserMock: vi.fn() }));

vi.mock("@utils/notifyUser", () => ({ notifyUser: notifyUserMock }));

afterEach(() => {
  useSettingsStore.setState({ harnessStatus: originalHarnessStatus });
  useSettingsStore.setState({ fullGlobalSettings: originalFullGlobalSettings });
  useUiStore.getState().setHarnessDetectionRetryResult(null);
  useHarnessUsageStore.setState({ snapshotsByHarness: {} });
});

describe("HarnessDropdown", () => {
  it("exposes a named listbox trigger and its controlled listbox", async () => {
    render(
      <HarnessDropdown
        id="harness"
        triggerAriaLabel="Harness"
        value={HARNESS_IDS.COPILOT_CLI}
        onChange={vi.fn()}
      />
    );

    const trigger = screen.getByRole("button", { name: /^Harness/ });
    expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-controls", "harness-listbox");
  });

  it("renders the hidden toggle after inline options", () => {
    const { container } = render(
      <HarnessDropdown
        value={HARNESS_IDS.COPILOT_CLI}
        onChange={vi.fn()}
        hiddenValues={[HARNESS_IDS.CLAUDE_CLI]}
        inline
      />
    );

    const wrapper = container.firstElementChild;
    expect(wrapper?.lastElementChild?.textContent).toContain("Show hidden");
  });

  it("shows an unavailable harness install hint on hover", () => {
    render(
      <HarnessDropdown
        value={HARNESS_IDS.COPILOT_CLI}
        onChange={vi.fn()}
        harnessStatus={{
          [HARNESS_IDS.COPILOT_CLI]: {
            available: false,
            status: HARNESS_STATUS_STRINGS.UNAVAILABLE,
            installCommand: "npm install -g @github/copilot",
          },
        }}
      />
    );

    expect(
      screen.getByTitle(
        "Install via: npm install -g @github/copilot property: harness = copilot-cli"
      )
    ).toBeInTheDocument();
  });

  it("shows retry only for an unavailable selected harness", () => {
    const { rerender } = render(
      <HarnessDropdown
        value={HARNESS_IDS.COPILOT_CLI}
        onChange={vi.fn()}
        harnessStatus={{
          [HARNESS_IDS.COPILOT_CLI]: {
            available: true,
            status: HARNESS_STATUS_STRINGS.AVAILABLE,
          },
        }}
      />
    );

    expect(
      screen.queryByRole("button", { name: "Retry harness detection" })
    ).toBeNull();

    rerender(
      <HarnessDropdown
        value={HARNESS_IDS.COPILOT_CLI}
        onChange={vi.fn()}
        harnessStatus={{
          [HARNESS_IDS.COPILOT_CLI]: {
            available: false,
            status: HARNESS_STATUS_STRINGS.UNAVAILABLE,
          },
        }}
      />
    );

    expect(
      screen.getByRole("button", { name: "Retry harness detection" })
    ).toBeInTheDocument();
  });

  it("shows pending state and reports the retried harness as available", async () => {
    render(
      <HarnessDropdown
        value={HARNESS_IDS.COPILOT_CLI}
        onChange={vi.fn()}
        harnessStatus={{
          [HARNESS_IDS.COPILOT_CLI]: {
            available: false,
            status: HARNESS_STATUS_STRINGS.UNAVAILABLE,
          },
        }}
      />
    );

    const retryButton = screen.getByRole("button", {
      name: "Retry harness detection",
    });
    fireEvent.click(retryButton);

    expect(
      screen.getByRole("button", { name: "Retrying harness detection" })
    ).toBeDisabled();
    const calls = vi.mocked(window.vscodeApi!.postMessage).mock.calls;
    const request = calls[calls.length - 1]?.[0] as {
      type: string;
      requestId: string;
    };
    expect(request.type).toBe(MESSAGE_TYPES.RETRY_HARNESS_DETECTION);

    useUiStore.getState().setHarnessDetectionRetryResult({
      requestId: request.requestId,
      success: true,
      availableHarnesses: [HARNESS_IDS.COPILOT_CLI],
    });

    await waitFor(() => {
      expect(notifyUserMock).toHaveBeenCalledWith(
        "Copilot CLI is available.",
        "success"
      );
    });
    expect(
      screen.getByRole("button", { name: "Retry harness detection" })
    ).toBeEnabled();
  });

  it("warns when the retried harness is still missing but another was found", async () => {
    render(
      <HarnessDropdown
        value={HARNESS_IDS.ANTIGRAVITY_CLI}
        onChange={vi.fn()}
        harnessStatus={{
          [HARNESS_IDS.ANTIGRAVITY_CLI]: {
            available: false,
            status: HARNESS_STATUS_STRINGS.UNAVAILABLE,
          },
        }}
      />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Retry harness detection" })
    );
    const calls = vi.mocked(window.vscodeApi!.postMessage).mock.calls;
    const request = calls[calls.length - 1]?.[0] as { requestId: string };
    useUiStore.getState().setHarnessDetectionRetryResult({
      requestId: request.requestId,
      success: true,
      availableHarnesses: [HARNESS_IDS.CLAUDE_CLI],
    });

    await waitFor(() => {
      expect(notifyUserMock).toHaveBeenCalledWith(
        "Antigravity CLI is still not available. Detected: Claude Code.",
        "warning"
      );
    });
  });

  it("reports a failed retry and clears pending state", async () => {
    render(
      <HarnessDropdown
        value={HARNESS_IDS.COPILOT_CLI}
        onChange={vi.fn()}
        harnessStatus={{
          [HARNESS_IDS.COPILOT_CLI]: {
            available: false,
            status: HARNESS_STATUS_STRINGS.UNAVAILABLE,
          },
        }}
      />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Retry harness detection" })
    );
    const calls = vi.mocked(window.vscodeApi!.postMessage).mock.calls;
    const request = calls[calls.length - 1]?.[0] as {
      requestId: string;
    };
    useUiStore.getState().setHarnessDetectionRetryResult({
      requestId: request.requestId,
      success: false,
      error: "CLI not installed",
    });

    await waitFor(() => {
      expect(notifyUserMock).toHaveBeenCalledWith("CLI not installed", "error");
    });
    expect(
      screen.getByRole("button", { name: "Retry harness detection" })
    ).toBeEnabled();
  });

  it("shows no status text, just a combined tooltip, when a harness is available with no usage data", () => {
    render(
      <HarnessDropdown
        value={HARNESS_IDS.CLAUDE_CLI}
        onChange={vi.fn()}
        harnessStatus={{
          [HARNESS_IDS.CLAUDE_CLI]: { available: true, status: "available" },
        }}
        inline
      />
    );

    expect(screen.queryByText("Available")).not.toBeInTheDocument();
    expect(screen.getByTitle("Available | No usage data")).toBeInTheDocument();
  });

  it("shows a percentage badge before the status dot when usage data exists", () => {
    // The badge is hidden below a 180px measured width; jsdom reports 0 by
    // default, so stub a wide layout for this assertion.
    const getBoundingClientRect = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(() => ({ width: 300, height: 20 }) as DOMRect);

    try {
      expect(document.createElement("div").getBoundingClientRect().width).toBe(
        300
      );

      useHarnessUsageStore.setState({
        snapshotsByHarness: {
          [HARNESS_IDS.CLAUDE_CLI]: {
            harnessId: HARNESS_IDS.CLAUDE_CLI,
            updatedAt: Date.now(),
            quota: {
              harnessId: HARNESS_IDS.CLAUDE_CLI,
              source: HARNESS_QUOTA_SOURCES.PROVIDER_LIVE,
              fetchedAt: Date.now(),
              staleAfterMs: 5 * 60 * 1000,
              windows: [
                {
                  id: "5h",
                  kind: HARNESS_USAGE_WINDOW_KINDS.ROLLING,
                  label: "5-hour",
                  percentUsed: 25,
                  unit: HARNESS_USAGE_UNITS.PERCENT,
                  confidence: HARNESS_USAGE_CONFIDENCE.EXACT,
                },
              ],
            },
            observed: {},
          },
        },
      });
      useSettingsStore.setState({
        fullGlobalSettings: {
          settings: {
            ...CTRLYOKE_SETTINGS_DEFAULTS,
            usageTracking: {
              ...CTRLYOKE_SETTINGS_DEFAULTS.usageTracking,
              percentDirection: STATUS_LINE_USAGE_DIRECTIONS.REMAINING,
            },
          },
          sources: {},
          isMultiRoot: false,
        },
      });

      const { container } = render(
        <HarnessDropdown
          value={HARNESS_IDS.CLAUDE_CLI}
          onChange={vi.fn()}
          harnessStatus={{
            [HARNESS_IDS.CLAUDE_CLI]: { available: true, status: "available" },
          }}
          inline
        />
      );

      const badge = screen.queryByText("75%");
      const claudeButton = screen.queryByRole("button", { name: /Claude/ });
      const claudeRowText =
        claudeButton?.parentElement?.textContent?.trim() ??
        container.textContent?.trim() ??
        "(Claude row not rendered)";
      const usageSnapshot =
        useHarnessUsageStore.getState().snapshotsByHarness[
          HARNESS_IDS.CLAUDE_CLI
        ];
      const percentDirection =
        useSettingsStore.getState().fullGlobalSettings?.settings.usageTracking
          .percentDirection ?? "(unset)";

      expect(
        badge,
        `Expected the Claude quota badge to show 75%. Usage snapshot: ${JSON.stringify(usageSnapshot)}. Settings percentDirection: ${percentDirection}. Claude row text: ${claudeRowText}`
      ).toBeInTheDocument();
      expect(
        screen.getByTitle(/^Available \| 75% remaining 5-hour \(updated .+\)$/)
      ).toBeInTheDocument();
    } finally {
      getBoundingClientRect.mockRestore();
    }
  });

  it("shows preflight guidance only when every harness is unavailable", () => {
    useSettingsStore.setState({
      harnessStatus: Object.fromEntries(
        Object.values(HARNESS_IDS).map((id) => [
          id,
          {
            available: false,
            status: "unavailable",
            installCommand: `Install ${id}`,
          },
        ])
      ) as typeof originalHarnessStatus,
    });

    render(<HarnessPreflightPanel />);

    expect(
      screen.getByText("No CLI coding agent is available")
    ).toBeInTheDocument();
    expect(screen.getByText("Install codex-cli")).toBeInTheDocument();
    // VS Code's default <code> background is paired with its own foreground; the
    // command overrides the foreground, so it must also own the (themed)
    // background or high-contrast light renders dark text on a dark fill.
    expect(screen.getByText("Install codex-cli")).toHaveClass("bg-code-block");
    expect(
      screen.getByRole("button", {
        name: "Copy install command for Codex",
      })
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: /^Copy install command for / })
    ).toHaveLength(Object.values(HARNESS_IDS).length);
  });

  it("flags a harness below the minimum with a warning dot and update guidance", () => {
    const { container } = render(
      <HarnessDropdown
        value={HARNESS_IDS.COPILOT_CLI}
        onChange={vi.fn()}
        harnessStatus={{
          [HARNESS_IDS.COPILOT_CLI]: {
            available: true,
            status: HARNESS_STATUS_STRINGS.AVAILABLE,
            version: {
              status: HARNESS_VERSION_STATUSES.BELOW_MINIMUM,
              installedVersion: "1.0.10",
              minimumVersion: "1.0.19",
              testedWithVersion: "1.0.92",
              updateCommand: "copilot update",
            },
          },
        }}
      />
    );

    expect(
      container.querySelector('[data-harness-status="below-minimum"]')
    ).not.toBeNull();
    expect(
      screen.getByTitle(
        "Available — Installed version 1.0.10 is older than the minimum supported version 1.0.19 and may not work correctly. Update with: copilot update property: harness = copilot-cli"
      )
    ).toBeInTheDocument();
  });

  it("does not flag a harness that is merely older than the version ctrlyoke was tested with", () => {
    const { container } = render(
      <HarnessDropdown
        value={HARNESS_IDS.COPILOT_CLI}
        onChange={vi.fn()}
        harnessStatus={{
          [HARNESS_IDS.COPILOT_CLI]: {
            available: true,
            status: HARNESS_STATUS_STRINGS.AVAILABLE,
            version: {
              status: HARNESS_VERSION_STATUSES.SUPPORTED,
              installedVersion: "1.0.50",
              minimumVersion: "1.0.19",
              testedWithVersion: "1.0.92",
              updateCommand: "copilot update",
            },
          },
        }}
      />
    );

    expect(
      container.querySelector('[data-harness-status="available"]')
    ).not.toBeNull();
    expect(
      container.querySelector('[data-harness-status="below-minimum"]')
    ).toBeNull();
  });

  it("shows install commands in preflight for every unavailable harness", () => {
    useSettingsStore.setState({
      harnessStatus: Object.fromEntries(
        Object.values(HARNESS_IDS).map((id) => [
          id,
          {
            available: false,
            status: "unavailable",
            installCommand: `Install ${id}`,
          },
        ])
      ) as typeof originalHarnessStatus,
    });

    render(<HarnessPreflightPanel />);

    expect(screen.getByText("Install codex-cli")).toBeInTheDocument();
    expect(screen.getByText("Install claude-cli")).toBeInTheDocument();
  });

  it("re-detects every harness from preflight and disappears once one is found", async () => {
    const unavailable = Object.fromEntries(
      Object.values(HARNESS_IDS).map((id) => [
        id,
        {
          available: false,
          status: HARNESS_STATUS_STRINGS.UNAVAILABLE,
          installCommand: `Install ${id}`,
        },
      ])
    ) as typeof originalHarnessStatus;
    useSettingsStore.setState({ harnessStatus: unavailable });

    render(<HarnessPreflightPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));

    expect(
      screen.getByRole("button", { name: "Checking for CLI coding agents" })
    ).toBeDisabled();
    const calls = vi.mocked(window.vscodeApi!.postMessage).mock.calls;
    const request = calls[calls.length - 1]?.[0] as {
      type: string;
      requestId: string;
    };
    expect(request.type).toBe(MESSAGE_TYPES.RETRY_HARNESS_DETECTION);

    act(() => {
      useSettingsStore.setState({
        harnessStatus: {
          ...unavailable,
          [HARNESS_IDS.CLAUDE_CLI]: {
            available: true,
            status: HARNESS_STATUS_STRINGS.AVAILABLE,
          },
        },
      });
      useUiStore.getState().setHarnessDetectionRetryResult({
        requestId: request.requestId,
        success: true,
        availableHarnesses: [HARNESS_IDS.CLAUDE_CLI],
      });
    });

    await waitFor(() => {
      expect(notifyUserMock).toHaveBeenCalledWith(
        "Detected: Claude Code.",
        "success"
      );
    });
    expect(
      screen.queryByText("No CLI coding agent is available")
    ).not.toBeInTheDocument();
  });

  it("refreshes the harness list from the open dropdown while another harness is available", async () => {
    const initial = {
      ...originalHarnessStatus,
      [HARNESS_IDS.CLAUDE_CLI]: {
        available: true,
        status: HARNESS_STATUS_STRINGS.AVAILABLE,
      },
      [HARNESS_IDS.CODEX_CLI]: {
        available: false,
        status: HARNESS_STATUS_STRINGS.UNAVAILABLE,
      },
    } as typeof originalHarnessStatus;
    const { rerender } = render(
      <HarnessDropdown
        value={HARNESS_IDS.CLAUDE_CLI}
        onChange={vi.fn()}
        harnessStatus={initial}
      />
    );

    // The selected harness is available, so the trigger offers no retry...
    expect(
      screen.queryByRole("button", { name: "Retry harness detection" })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Claude Code/ }));
    expect(
      screen.getByRole("button", { name: /Codex/ }).closest("button")
    ).toBeDisabled();

    // ...but the open list always can re-detect.
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh harness list" })
    );
    expect(
      screen.getByRole("button", { name: "Checking for installed harnesses" })
    ).toBeDisabled();
    const calls = vi.mocked(window.vscodeApi!.postMessage).mock.calls;
    const request = calls[calls.length - 1]?.[0] as {
      type: string;
      requestId: string;
    };
    expect(request.type).toBe(MESSAGE_TYPES.RETRY_HARNESS_DETECTION);

    const refreshed = {
      ...initial,
      [HARNESS_IDS.CODEX_CLI]: {
        available: true,
        status: HARNESS_STATUS_STRINGS.AVAILABLE,
      },
    } as typeof originalHarnessStatus;
    rerender(
      <HarnessDropdown
        value={HARNESS_IDS.CLAUDE_CLI}
        onChange={vi.fn()}
        harnessStatus={refreshed}
      />
    );
    act(() => {
      useUiStore.getState().setHarnessDetectionRetryResult({
        requestId: request.requestId,
        success: true,
        availableHarnesses: [HARNESS_IDS.CLAUDE_CLI, HARNESS_IDS.CODEX_CLI],
      });
    });

    await waitFor(() => {
      expect(notifyUserMock).toHaveBeenCalledWith(
        "Detected: Claude Code, Codex.",
        "success"
      );
    });
    expect(screen.getByRole("button", { name: /Codex/ })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Refresh harness list" })
    ).toBeEnabled();
  });

  it("warns from preflight when re-detection still finds nothing", async () => {
    useSettingsStore.setState({
      harnessStatus: Object.fromEntries(
        Object.values(HARNESS_IDS).map((id) => [
          id,
          { available: false, status: HARNESS_STATUS_STRINGS.UNAVAILABLE },
        ])
      ) as typeof originalHarnessStatus,
    });

    render(<HarnessPreflightPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    const calls = vi.mocked(window.vscodeApi!.postMessage).mock.calls;
    const request = calls[calls.length - 1]?.[0] as { requestId: string };
    useUiStore.getState().setHarnessDetectionRetryResult({
      requestId: request.requestId,
      success: true,
      availableHarnesses: [],
    });

    await waitFor(() => {
      expect(notifyUserMock).toHaveBeenCalledWith(
        "No CLI coding agent was found. Install one, make sure it is on your PATH, then check again.",
        "warning"
      );
    });
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
  });
});

describe("HarnessDropdown — picker shortcut and keyboard navigation", () => {
  function press(target: PickerShortcutTarget) {
    act(() => {
      useUiStore.getState().requestPickerShortcut(target, { mobile: false });
    });
  }

  function activeValue() {
    return document
      .querySelector(".cy-dropdown-row-active")
      ?.getAttribute("data-listbox-value");
  }

  afterEach(() => {
    useUiStore.setState({ pickerShortcutRequest: null });
  });

  it("opens on the shortcut, skips unavailable and hidden harnesses, and commits", async () => {
    const onChange = vi.fn();
    render(
      <HarnessDropdown
        value={HARNESS_IDS.CLAUDE_CLI}
        onChange={onChange}
        shortcutTarget={PICKER_SHORTCUT_TARGETS.WORKFLOW_HARNESS}
        hiddenValues={[HARNESS_IDS.COPILOT_CLI]}
        harnessStatus={{
          [HARNESS_IDS.CODEX_CLI]: {
            available: false,
            status: HARNESS_STATUS_STRINGS.UNAVAILABLE,
          },
        }}
      />
    );

    press(PICKER_SHORTCUT_TARGETS.WORKFLOW_HARNESS);
    const listbox = await screen.findByRole("listbox");
    await waitFor(() => expect(listbox).toHaveFocus());
    expect(activeValue()).toBe(HARNESS_IDS.CLAUDE_CLI);

    // Codex (unavailable) and Copilot (hidden) are skipped.
    fireEvent.keyDown(listbox, { key: "ArrowDown" });
    expect(activeValue()).toBe(HARNESS_IDS.OPENCODE_CLI);

    fireEvent.keyDown(listbox, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(HARNESS_IDS.OPENCODE_CLI);
  });

  it("includes the Inherit sentinel inline and advances on a repeat press", async () => {
    render(
      <HarnessDropdown
        value={INHERIT_DEFAULT_OPTION}
        onChange={vi.fn()}
        showDefault
        inline
        shortcutTarget={PICKER_SHORTCUT_TARGETS.STEP_HARNESS}
      />
    );

    press(PICKER_SHORTCUT_TARGETS.STEP_HARNESS);
    const listbox = screen.getByRole("listbox");
    await waitFor(() => expect(listbox).toHaveFocus());
    expect(activeValue()).toBe(INHERIT_DEFAULT_OPTION);

    press(PICKER_SHORTCUT_TARGETS.STEP_HARNESS);
    expect(activeValue()).toBe(HARNESS_DISPLAY_ORDER[0]);
  });
});
