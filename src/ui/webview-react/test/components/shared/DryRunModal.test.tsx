import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useUiStore } from "@store/uiStore";
import type {
  TestRunPlacementPreview,
  WorkflowExecutionPreview,
} from "@root/types/ExecutionPreviewTypes";
import type { HarnessCapabilityRegistrySnapshot } from "@root/types/CompatibilityTypes";
import {
  CAPABILITY_DOMAINS,
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
  CAPABILITY_VERIFICATION_STATUSES,
  HARNESS_IDS,
  PERMISSION_MODES,
  PREVIEW_PROMPT_CATEGORIES,
  PREVIEW_TRUNCATION_REASON_COPY,
  PREVIEW_TRUNCATION_REASONS,
  WORKTREE_CONFIG_ORIGINS,
  WORKTREE_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  PREVIEW_STEP_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  formatSubWorkflowRunsLabel,
  INLINE_PROJECTION_UI_TEXT,
  TEST_RUN_PLACEMENT_KINDS,
} from "@root/types/DashboardConstants";
import { SUB_WORKFLOW_SOURCE_KINDS } from "@root/types/SubWorkflowTypes";
import { useHarnessCapabilityStore } from "@store/harnessCapabilityStore";
import { useExecutionPreviewStore } from "@store/executionPreviewStore";
import { useSettingsStore } from "@store/settingsStore";
import { useWorkflowStore } from "@store/workflowStore";
import { DryRunModal } from "@components/shared/DryRunModal";

const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock("@messaging/sendMessage", () => ({ sendMessage }));

const clipboardWriteText = vi.fn<(text: string) => Promise<void>>();

const preview: WorkflowExecutionPreview = {
  parallelGroups: [],
  parallelGroupPreflights: [],
  workflow: {
    name: "Preview Workflow",
    stepCount: 2,
    sourcePath: "C:/workspace/workflow.ctrlyoke.yaml",
    harnessIds: ["claude-cli"],
    totalByteCount: 128,
    totalTokenEstimate: 42,
    workspaceMutationCount: 1,
  },
  diagnostics: [
    {
      code: "compatibility.permissions.mode.partial",
      severity: "warning",
      harnessId: "claude-cli",
      capability: "mode",
      state: {
        fidelity: "partial",
        mechanism: "translated-cli",
        verification: "unknown",
      },
      message: "Permission mode is only partially translated.",
    },
  ],
  steps: [
    {
      stepIndex: 0,
      stepName: "Prepare",
      type: "prompt",
      resolvedProperties: {
        harnessId: "claude-cli",
        session: { present: false },
        skills: [],
        secrets: ["API_TOKEN"],
        mcpServerIds: [],
        hooks: [],
        permissions: { mode: "custom", allowedRules: [], deniedRules: [] },
        limits: { violations: [] },
        conditions: {
          pre: [],
          end: [],
          retry: { maxAttempts: 1 },
        },
        propertySources: {},
      },
      prompt: {
        totalByteCount: 128,
        includedBodyByteCount: 128,
        bodyBudgetBytes: 1024,
        sections: [
          {
            category: "prompt-text",
            byteCount: 128,
            lineCount: 1,
            tokenEstimate: 42,
            chunkIndex: 0,
            contentHash: "hash",
            body: "redacted prompt body",
            truncationReason: "body-budget",
          },
        ],
      },
      command: {
        executable: "claude",
        args: ["--print"],
        displayCommand: "& 'claude' '--print' [REDACTED]",
        displayShell: "powershell",
        requiresShellVerbatimArgs: false,
        cwd: "C:/workspace",
        environmentKeys: ["TOKEN"],
      },
      workspaceMutations: [
        {
          path: "C:/workspace/.claude/settings.json",
          scope: "shared",
          ownedKeys: ["permissions"],
          operation: "write",
          warning: "Workspace-wide side effect: May replace owned keys.",
        },
      ],
      variables: [],
      conditions: {
        pre: [],
        end: [],
        retry: { maxAttempts: 2, backoffSeconds: 1 },
        errorBehavior: "stop",
      },
      permissionApplication: {
        effectiveMode: "custom",
        rules: [],
        nativeArguments: ["--permission-mode", "custom"],
        diagnostics: [],
      },
      diagnostics: [],
    },
    {
      stepIndex: 1,
      stepName: "Verify",
      type: "script",
      resolvedProperties: {
        harnessId: "claude-cli",
        session: { present: false },
        skills: [],
        mcpServerIds: [],
        hooks: [],
        permissions: { allowedRules: [], deniedRules: [] },
        limits: { violations: [] },
        conditions: {
          pre: [],
          end: [],
          retry: { maxAttempts: 1 },
        },
        propertySources: {},
      },
      command: {
        executable: "/bin/sh",
        args: ["-c", "npm test"],
        displayCommand: "/bin/sh -c 'npm test'",
        displayShell: "posix",
        requiresShellVerbatimArgs: false,
        cwd: "C:/workspace",
        environmentKeys: [],
      },
      workspaceMutations: [],
      variables: [],
      conditions: {
        pre: [],
        end: [],
        retry: { maxAttempts: 1 },
      },
      diagnostics: [
        {
          code: "verify.warning",
          severity: "error",
          harnessId: "claude-cli",
          capability: "verify",
          state: {
            fidelity: "unsupported",
            mechanism: "none",
            verification: "unknown",
          },
          message: "Verification is unavailable.",
        },
      ],
    },
  ],
};

function openPreview(
  scope: { kind: "workflow" } | { kind: "step"; stepIndex: number },
  nextPreview: WorkflowExecutionPreview = preview
) {
  useExecutionPreviewStore.setState({
    preview: nextPreview,
    status: "ready",
    scope,
    displayedDefinitionRevision: 1,
    displayedAddress: {
      workflowKey: "workflow-a" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    },
    isStale: false,
  });
}

function makeCapabilitySnapshot(): HarnessCapabilityRegistrySnapshot {
  const harnesses = {} as HarnessCapabilityRegistrySnapshot["harnesses"];
  for (const harnessId of Object.values(HARNESS_IDS)) {
    const exactState = {
      fidelity: CAPABILITY_FIDELITIES.EXACT,
      mechanism: CAPABILITY_MECHANISMS.NATIVE,
      verification: CAPABILITY_VERIFICATION_STATUSES.VERIFIED,
    } as const;
    const declaration = {
      fidelity: CAPABILITY_FIDELITIES.EXACT,
      mechanism: CAPABILITY_MECHANISMS.NATIVE,
    } as const;
    harnesses[harnessId] = {
      available: true,
      descriptor: {
        harnessId,
        permissions: {
          mode: declaration,

          autoMode: declaration,
          allowedTools: declaration,
          deniedTools: declaration,
        },
      },
      effective: {
        permissions: {
          mode: exactState,

          autoMode: exactState,
          allowedTools: exactState,
          deniedTools: exactState,
        },
      },
    };
  }
  harnesses[HARNESS_IDS.CODEX_CLI].effective!.permissions!.allowedTools = {
    fidelity: CAPABILITY_FIDELITIES.UNSUPPORTED,
    mechanism: CAPABILITY_MECHANISMS.NONE,
    verification: CAPABILITY_VERIFICATION_STATUSES.VERIFIED,
  };
  return {
    schemaVersion: 1,
    enabledDomains: [CAPABILITY_DOMAINS.PERMISSIONS],
    harnesses,
  };
}

describe("DryRunModal", () => {
  beforeEach(() => {
    useExecutionPreviewStore.getState().reset();
    useUiStore.setState({ inlineFrames: [] });
    useWorkflowStore.getState().resetWorkflow();
    useSettingsStore.getState().resetSettings();
    useHarnessCapabilityStore.getState().resetCapabilitySnapshot();
    clipboardWriteText.mockReset();
    clipboardWriteText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWriteText },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens an editable inline wrapper from its preview and hides the action when frozen", async () => {
    const user = userEvent.setup();
    const address = {
      workflowKey: "workflow-a" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    };
    const wrapper = {
      type: "workflow",
      workflow: { steps: [{ prompt: "hello" }] },
      _runtime: { stepId: "wrapper" },
    } as any;
    const nested = {
      summary: "Inline workflow: 1 step",
      segment: "wrapper",
      queueStepCount: 1,
      finalStepOnly: false,
      steps: [],
      parallelGroups: [],
      parallelGroupPreflights: [],
    };
    const entry = {
      ...preview.steps[0],
      subWorkflow: {
        source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
        childName: "Child",
        nested,
      },
    } as WorkflowExecutionPreview["steps"][number];
    useUiStore.setState({
      displayedViewAddress: address,
      inlineProjectionReadOnly: null,
    });
    useWorkflowStore.setState({ steps: [wrapper] });
    openPreview({ kind: "workflow" }, { ...preview, steps: [entry] });
    const { rerender } = render(<DryRunModal scope={{ kind: "workflow" }} />);
    await user.click(screen.getByText("Runs Inline workflow: 1 step"));
    const edit = screen.getByRole("button", { name: /Edit inline workflow/ });
    act(() =>
      useWorkflowStore.setState({
        steps: [
          { ...wrapper, _runtime: { ...wrapper._runtime, startedAt: 1 } },
        ],
      })
    );
    expect(
      screen.queryByRole("button", { name: /Edit inline workflow/ })
    ).not.toBeInTheDocument();
    act(() => useWorkflowStore.setState({ steps: [wrapper] }));
    act(() =>
      useUiStore.setState({
        inlineFrames: [
          {
            depth: 1,
            address: null,
            committed: true,
            label: "Step",
            summary: "Inline",
          },
        ],
        inlineProjectionReadOnly: { reason: "started" } as any,
      })
    );
    expect(
      screen.queryByRole("button", { name: /Edit inline workflow/ })
    ).not.toBeInTheDocument();
    act(() =>
      useUiStore.setState({ inlineFrames: [], inlineProjectionReadOnly: null })
    );
    rerender(<DryRunModal scope={{ kind: "workflow" }} />);
    await user.click(
      screen.getByRole("button", { name: /Edit inline workflow/ })
    );
    expect(sendMessage).toHaveBeenCalledWith("openInlineProjection", {
      from: address,
      segment: "wrapper",
    });
    expect(useExecutionPreviewStore.getState().status).not.toBe("ready");
    void edit;
  });

  it("hides Run workflow and the host-side export inside an inline projection", () => {
    openPreview({ kind: "workflow" }, preview);
    const { rerender } = render(<DryRunModal scope={{ kind: "workflow" }} />);
    expect(screen.getByText("Run workflow")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();

    act(() => {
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
    });
    rerender(<DryRunModal scope={{ kind: "workflow" }} />);
    expect(screen.queryByText("Run workflow")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Export" })
    ).not.toBeInTheDocument();
    // Copying the preview stays: it sends nothing to the host.
    expect(
      screen.getByRole("button", { name: "Copy payload" })
    ).toBeInTheDocument();
  });

  it("shows named directory switch, create, and blocker details", () => {
    const worktree = {
      mode: WORKTREE_MODES.NAMED,
      eligible: true,
      origin: WORKTREE_CONFIG_ORIGINS.AUTHORED,
      branch: "feature",
      directory: "shared-dir",
      setupCommand: "npm ci -- web",
      plannedDirectory: "/repo/shared-dir",
      plannedDirectoryIsExact: true,
    } as const;
    openPreview(
      { kind: "workflow" },
      {
        ...preview,
        worktree: { ...worktree, directoryCurrentBranch: "old-branch" },
      }
    );
    const { rerender } = render(<DryRunModal scope={{ kind: "workflow" }} />);
    expect(screen.getByText("npm ci -- web")).toBeInTheDocument();
    expect(screen.getByText(/Will switch from/)).toHaveTextContent(
      "old-branch"
    );

    openPreview(
      { kind: "workflow" },
      {
        ...preview,
        worktree: { ...worktree, directoryCurrentBranch: "feature" },
      }
    );
    rerender(<DryRunModal scope={{ kind: "workflow" }} />);
    expect(screen.queryByText(/Will switch from/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Will create directory at/)
    ).not.toBeInTheDocument();

    openPreview(
      { kind: "workflow" },
      { ...preview, worktree: { ...worktree, plannedDirectoryIsExact: false } }
    );
    rerender(<DryRunModal scope={{ kind: "workflow" }} />);
    expect(screen.getByText(/Will create directory at/)).toHaveTextContent(
      "/repo/shared-dir"
    );

    openPreview(
      { kind: "workflow" },
      {
        ...preview,
        worktree: {
          ...worktree,
          switchBlocker: "Directory has uncommitted changes",
        },
      }
    );
    rerender(<DryRunModal scope={{ kind: "workflow" }} />);
    expect(
      screen.getByText("Directory has uncommitted changes")
    ).toBeInTheDocument();
  });

  it("renders the workflow overview and wide master rail", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 800,
      height: 400,
      x: 0,
      y: 0,
      top: 0,
      right: 800,
      bottom: 400,
      left: 0,
      toJSON: () => ({}),
    });
    openPreview({ kind: "workflow" });

    render(<DryRunModal scope={{ kind: "workflow" }} />);

    expect(screen.getByText("Workflow summary")).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "Dry run sections" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prepare" })).toBeInTheDocument();
    expect(screen.getByText("Workflow timeline")).toBeInTheDocument();
  });

  it("renders grouped members in a bordered block with failFast and width", () => {
    const groupedPreview: WorkflowExecutionPreview = {
      ...preview,
      parallelGroups: [
        {
          id: "group",
          startIndex: 0,
          endIndex: 1,
          failFast: true,
        },
      ],
      parallelGroupPreflights: [
        {
          parallelGroupId: "group",
          effectiveWidth: 1,
          executableMemberCount: 2,
        },
      ],
      steps: preview.steps.slice(0, 2).map((step) => ({
        ...step,
        parallelGroupId: "group",
      })),
    };
    openPreview({ kind: "workflow" }, groupedPreview);

    render(<DryRunModal scope={{ kind: "workflow" }} />);

    expect(screen.getByText("Parallel steps 1–2")).toBeInTheDocument();
    expect(
      screen.getByText("failFast: true · runs sequentially")
    ).toBeInTheDocument();
  });

  it("shows the workflow portability report as an overview section", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({
      steps: [{ prompt: "Use the configured tools" }],
    });
    useSettingsStore.getState().setWorkflowProperties({
      toolPermissions: {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["shell(git:*)"],
        deniedTools: [],
      },
    });
    useHarnessCapabilityStore
      .getState()
      .setCapabilitySnapshot(makeCapabilitySnapshot());
    openPreview({ kind: "workflow" });

    render(<DryRunModal scope={{ kind: "workflow" }} />);

    expect(
      screen.getByText("Harness compatibility report")
    ).toBeInTheDocument();
    expect(screen.getByText("Unsupported")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Show Codex details" })
    );
    expect(screen.getByText("Codex details")).toBeInTheDocument();
  });

  it("shows granted secret names with a redacted marker and never a value", () => {
    openPreview({ kind: "step", stepIndex: 0 });

    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    expect(screen.getByText("API_TOKEN [REDACTED]")).toBeInTheDocument();
    expect(screen.queryByText("super-secret-value")).not.toBeInTheDocument();
  });

  it("hides harness details for script and workflow steps", () => {
    for (const [type, subWorkflow] of [
      [PREVIEW_STEP_TYPES.SCRIPT, undefined],
      [
        PREVIEW_STEP_TYPES.WORKFLOW,
        {
          source: SUB_WORKFLOW_SOURCE_KINDS.FILE,
          workflowPath: "child.ctrlyoke.yaml",
        },
      ],
    ] as const) {
      const step = {
        ...preview.steps[0],
        type,
        ...(subWorkflow ? { subWorkflow } : {}),
      } as WorkflowExecutionPreview["steps"][number];
      openPreview(
        { kind: "step", stepIndex: 0 },
        {
          ...preview,
          steps: [step],
        }
      );
      const { unmount } = render(
        <DryRunModal scope={{ kind: "step", stepIndex: 0 }} />
      );

      expect(screen.queryByText("Harness", { selector: "dt" })).toBeNull();
      expect(screen.queryByText("Model", { selector: "dt" })).toBeNull();
      expect(
        screen.queryByText("Permission mode", { selector: "dt" })
      ).toBeNull();
      expect(screen.queryByTitle("Claude Code")).toBeNull();
      unmount();
    }
  });

  it("collapses the workflow rail into CustomSelect below the narrow breakpoint", () => {
    openPreview({ kind: "workflow" });

    render(<DryRunModal scope={{ kind: "workflow" }} />);

    expect(
      screen.queryByRole("navigation", { name: "Dry run sections" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Select dry run section" })
    ).toBeInTheDocument();
  });

  it("renders step scope without Overview or the rail", async () => {
    const user = userEvent.setup();
    openPreview({ kind: "step", stepIndex: 0 });

    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    expect(screen.queryByText("Workflow summary")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "Dry run sections" })
    ).not.toBeInTheDocument();
    expect(screen.getByText("Resolved execution")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Command" }));
    expect(
      screen.getByText("& 'claude' '--print' [REDACTED]")
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Conditions" }));
    expect(
      screen.getByText("Maximum attempts").parentElement
    ).toHaveTextContent("Maximum attempts2");
  });

  it.each([
    [
      { kind: "on", detail: "Codex workspace-write" },
      "Sandboxed: Codex workspace-write",
    ],
    [{ kind: "off" }, "Sandbox off"],
    [{ kind: "harness" }, "Harness setting"],
  ] as const)("shows the step's effective sandbox (%o)", (sandbox, label) => {
    openPreview(
      { kind: "step", stepIndex: 0 },
      {
        ...preview,
        steps: [{ ...preview.steps[0], sandbox: { ...sandbox } }],
      }
    );

    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    expect(screen.getByText("Sandbox").parentElement).toHaveTextContent(
      `Sandbox${label}`
    );
  });

  describe("Test run placement (I11)", () => {
    const withPlacement = (
      testRunPlacement: TestRunPlacementPreview | undefined
    ): WorkflowExecutionPreview => ({ ...preview, testRunPlacement });

    it("shows a planned fresh worktree as any worktree is shown, in step scope", () => {
      openPreview(
        { kind: "step", stepIndex: 0 },
        withPlacement({
          kind: TEST_RUN_PLACEMENT_KINDS.ISOLATED,
          worktree: {
            mode: WORKTREE_MODES.MANAGED,
            origin: WORKTREE_CONFIG_ORIGINS.AUTHORED,
            base: "release/1.2",
            setupCommand: "npm ci",
            eligible: true,
            plannedDirectoryIsExact: false,
            plannedDirectoryNotice:
              INLINE_PROJECTION_UI_TEXT.TEST_RUN_PLACEMENT_ISOLATED_NOTE,
          },
        })
      );

      render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

      const section = screen.getByTestId("dry-run-test-run-placement");
      expect(
        within(section).getByText(
          INLINE_PROJECTION_UI_TEXT.TEST_RUN_PLACEMENT_TITLE
        )
      ).toBeInTheDocument();
      expect(within(section).getByText("Worktree")).toBeInTheDocument();
      expect(within(section).getByText("release/1.2")).toBeInTheDocument();
      expect(within(section).getByText("npm ci")).toBeInTheDocument();
      expect(
        within(section).getByText(
          INLINE_PROJECTION_UI_TEXT.TEST_RUN_PLACEMENT_ISOLATED_NOTE
        )
      ).toBeInTheDocument();
    });

    it("says the workspace checkout needs confirmation, and why", () => {
      openPreview(
        { kind: "step", stepIndex: 0 },
        withPlacement({
          kind: TEST_RUN_PLACEMENT_KINDS.WORKSPACE,
          why: "its worktree is false",
        })
      );

      render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

      const note = screen.getByTestId("dry-run-test-run-placement-workspace");
      expect(note).toHaveTextContent(
        "This Test run would run in the workspace checkout because its worktree is false."
      );
      expect(note).toHaveTextContent("confirm");
    });

    it("names an unresolvable base with the git detail", () => {
      openPreview(
        { kind: "step", stepIndex: 0 },
        withPlacement({
          kind: TEST_RUN_PLACEMENT_KINDS.UNRESOLVABLE,
          base: "no-such-branch",
          detail: "unknown revision",
        })
      );

      render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

      const note = screen.getByTestId(
        "dry-run-test-run-placement-unresolvable"
      );
      expect(note).toHaveTextContent("no-such-branch");
      expect(note).toHaveTextContent("unknown revision");
    });

    it("shows nothing for a preview without a placement", () => {
      openPreview({ kind: "step", stepIndex: 0 }, withPlacement(undefined));

      render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

      expect(
        screen.queryByTestId("dry-run-test-run-placement")
      ).not.toBeInTheDocument();
    });
  });

  it("keeps tab order and primary icon shapes stable while showing severity and permission badges", () => {
    const diagnosticPreview: WorkflowExecutionPreview = {
      ...preview,
      steps: [
        {
          ...preview.steps[0],
          resolvedProperties: {
            ...preview.steps[0].resolvedProperties,
            permissions: {
              ...preview.steps[0].resolvedProperties.permissions,
              mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL,
            },
          },
          diagnostics: [preview.steps[1].diagnostics[0]],
          permissionApplication: {
            ...preview.steps[0].permissionApplication!,
            diagnostics: [preview.diagnostics[0]],
          },
        },
      ],
    };
    openPreview({ kind: "step", stepIndex: 0 }, diagnosticPreview);

    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    const tabBar = screen.getByRole("tab", { name: "Summary" })
      .parentElement as HTMLElement;
    expect(
      Array.from(tabBar.querySelectorAll("button")).map(
        (button) => button.title
      )
    ).toEqual(["Summary", "Command", "Payload", "Conditions"]);

    const summary = screen.getByRole("tab", { name: "Summary" });
    expect(summary.querySelector(".codicon-map-vertical")).toBeInTheDocument();
    expect(summary.querySelector(".codicon-error")).toBeInTheDocument();
    expect(summary.querySelector(".codicon-warning")).not.toBeInTheDocument();
    // The badge alone carries the severity color; the primary map-vertical
    // icon stays at its default (active-tab) color.
    expect(summary).not.toHaveClass("text-error-fg");
    expect(summary).toHaveClass("text-foreground");
    expect(summary.querySelector(".codicon-error")).toHaveClass(
      "text-error-fg"
    );

    const command = screen.getByRole("tab", { name: "Command" });
    expect(command.querySelector(".codicon-terminal")).toBeInTheDocument();
    expect(command.querySelector(".codicon-shield")).toBeInTheDocument();
    expect(command.querySelector(".codicon-error")).not.toBeInTheDocument();
    expect(command.querySelector(".codicon-warning")).not.toBeInTheDocument();
    // The badge alone carries the permission-mode color; the primary
    // terminal icon stays at its default (inactive-tab) color.
    expect(command).not.toHaveClass("text-error-fg");
    expect(command).toHaveClass("text-description-fg");
    expect(command.querySelector(".codicon-shield")).toHaveClass(
      "text-error-fg"
    );

    expect(
      screen
        .getByRole("tab", { name: "Conditions" })
        .querySelector(".codicon-coverage")
    ).toBeInTheDocument();
  });

  it("omits the command permission badge for none mode", () => {
    const noneModePreview: WorkflowExecutionPreview = {
      ...preview,
      steps: [
        {
          ...preview.steps[0],
          resolvedProperties: {
            ...preview.steps[0].resolvedProperties,
            permissions: {
              ...preview.steps[0].resolvedProperties.permissions,
              mode: PERMISSION_MODES.NONE,
            },
          },
        },
      ],
    };
    openPreview({ kind: "step", stepIndex: 0 }, noneModePreview);

    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    expect(
      screen
        .getByRole("tab", { name: "Command" })
        .querySelector(".codicon-terminal")
    ).toBeInTheDocument();
    expect(
      screen
        .getByRole("tab", { name: "Command" })
        .querySelector(".codicon-shield")
    ).not.toBeInTheDocument();
  });

  it("formats byte and token magnitudes while keeping plain counts exact", () => {
    const magnitude = 1_234_567;
    const magnitudePreview: WorkflowExecutionPreview = {
      ...preview,
      workflow: {
        ...preview.workflow,
        totalByteCount: magnitude,
        totalTokenEstimate: magnitude,
      },
      steps: preview.steps.map((step) =>
        step.stepIndex === 0
          ? {
              ...step,
              prompt: {
                ...step.prompt!,
                totalByteCount: magnitude,
                includedBodyByteCount: magnitude,
                sections: step.prompt!.sections.map((section) => ({
                  ...section,
                  byteCount: magnitude,
                  tokenEstimate: magnitude,
                })),
              },
            }
          : step
      ),
    };
    openPreview({ kind: "workflow" }, magnitudePreview);

    render(<DryRunModal scope={{ kind: "workflow" }} />);

    const summary = screen.getByText("Workflow summary")
      .parentElement as HTMLElement;
    expect(summary).toHaveTextContent("Payload bytes1.2M");
    expect(summary).toHaveTextContent("Token estimate1.2M");
    expect(summary).toHaveTextContent("Steps2");
    expect(summary).toHaveTextContent("Workspace mutations1");
  });

  it("renders the workflow timeline in step order and skips empty steps", () => {
    const emptyStepPreview: WorkflowExecutionPreview = {
      ...preview,
      steps: preview.steps.map((step) =>
        step.stepIndex === 1 ? { ...step, command: undefined } : step
      ),
    };
    openPreview({ kind: "workflow" }, emptyStepPreview);

    render(<DryRunModal scope={{ kind: "workflow" }} />);

    expect(screen.getByLabelText("Step 1: Prepare")).toBeInTheDocument();
    expect(screen.queryByLabelText("Step 2: Verify")).not.toBeInTheDocument();
  });

  it("switches per-step timeline links without closing the modal", async () => {
    const user = userEvent.setup();
    openPreview({ kind: "step", stepIndex: 0 });
    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    await user.click(
      screen.getByRole("button", { name: "View in Payload tab" })
    );
    expect(screen.getByText("Categorized payload")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Summary" }));
    await user.click(
      screen.getByRole("button", { name: "View in Command tab" })
    );
    expect(screen.getByText("(PowerShell)")).toBeInTheDocument();
  });

  it("selects the step before switching tabs from the overview timeline", async () => {
    const user = userEvent.setup();
    openPreview({ kind: "workflow" });
    render(<DryRunModal scope={{ kind: "workflow" }} />);

    const verifyTimeline = screen.getByLabelText("Step 2: Verify");
    await user.click(
      within(verifyTimeline.parentElement as HTMLElement).getByRole("button", {
        name: "View in Command tab",
      })
    );

    expect(screen.getByText("(POSIX shell)")).toBeInTheDocument();
    expect(screen.getByText("/bin/sh -c 'npm test'")).toBeInTheDocument();
  });

  it("collapses consecutive run-local mutations while keeping them reachable", async () => {
    const user = userEvent.setup();
    const runLocalPreview: WorkflowExecutionPreview = {
      ...preview,
      steps: preview.steps.map((step) =>
        step.stepIndex === 0
          ? {
              ...step,
              workspaceMutations: [
                {
                  path: "C:/workspace/.ctrlyoke/temp/one.json",
                  scope: "run-local",
                  ownedKeys: ["hooks"],
                  operation: "write",
                },
                {
                  path: "C:/workspace/.ctrlyoke/temp/two.json",
                  scope: "run-local",
                  ownedKeys: [],
                  operation: "delete",
                },
                {
                  scope: "run-local",
                  ownedKeys: [],
                  operation: "update environment",
                },
              ],
            }
          : step
      ),
    };
    openPreview({ kind: "step", stepIndex: 0 }, runLocalPreview);
    const displayedPreview = useExecutionPreviewStore.getState().preview;
    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    expect(
      screen.getByRole("button", { name: /3 internal changes/ })
    ).toBeInTheDocument();
    expect(
      screen.queryByText("C:/workspace/.ctrlyoke/temp/one.json")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Merges into existing keys:")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Workspace-wide side effect")
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /3 internal changes/ })
    );

    expect(
      screen.getByText("C:/workspace/.ctrlyoke/temp/one.json")
    ).toBeInTheDocument();
    expect(
      screen.getByText("C:/workspace/.ctrlyoke/temp/two.json")
    ).toBeInTheDocument();
    expect(
      screen.getAllByText("Internal — .ctrlyoke/temp, cleared after this run")
    ).toHaveLength(3);
    expect(useExecutionPreviewStore.getState().preview).toBe(displayedPreview);
  });

  it("renders shared mutations expanded with warning and merge-key details", () => {
    openPreview({ kind: "step", stepIndex: 0 });
    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    expect(
      screen.getByText("Workspace-wide side effect: May replace owned keys.")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Merges into existing keys: permissions")
    ).toBeInTheDocument();
  });

  it("shows the per-step tabs and every DTO truncation reason", async () => {
    const user = userEvent.setup();
    openPreview({ kind: "step", stepIndex: 0 });
    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    await user.click(screen.getByRole("tab", { name: "Payload" }));

    expect(screen.getByText("Categorized payload")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Preview only: the dry-run preview budget cut off this chunk's body here. The harness still receives it in full."
      )
    ).toBeInTheDocument();
    expect(screen.getByText("redacted prompt body")).toBeInTheDocument();
  });

  it("renders file references as direct references without chunk or warning styling", async () => {
    const user = userEvent.setup();
    const filePath = "C:\\workspace\\dev\\backlog\\DRY_RUN_PREVIEW_PLAN.md";
    const fileReferencePreview: WorkflowExecutionPreview = {
      ...preview,
      steps: [
        {
          ...preview.steps[0],
          prompt: {
            totalByteCount: 34126,
            includedBodyByteCount: 0,
            bodyBudgetBytes: 1024,
            sections: [
              {
                category: PREVIEW_PROMPT_CATEGORIES.FILE_REFERENCE,
                byteCount: 34126,
                lineCount: null,
                tokenEstimate: 7290,
                chunkIndex: 0,
                contentHash: null,
                truncationReason: PREVIEW_TRUNCATION_REASONS.REFERENCE,
                path: filePath,
              },
            ],
          },
        },
      ],
    };
    openPreview({ kind: "step", stepIndex: 0 }, fileReferencePreview);

    const { container } = render(
      <DryRunModal scope={{ kind: "step", stepIndex: 0 }} />
    );
    await user.click(screen.getByRole("tab", { name: "Payload" }));

    expect(
      screen.getByText("File reference DRY_RUN_PREVIEW_PLAN.md")
    ).toBeInTheDocument();
    expect(screen.getByText(filePath)).toBeInTheDocument();
    expect(
      screen.getByText(
        PREVIEW_TRUNCATION_REASON_COPY[PREVIEW_TRUNCATION_REASONS.REFERENCE]
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/chunk/i)).not.toBeInTheDocument();
    expect(container.querySelector(".codicon-warning")).not.toBeInTheDocument();
    expect(container.querySelector(".text-warning-fg")).not.toBeInTheDocument();
  });

  it("uses category labels and neutral styling for the prior-context placeholder", async () => {
    const user = userEvent.setup();
    const placeholderPreview: WorkflowExecutionPreview = {
      ...preview,
      steps: [
        {
          ...preview.steps[0],
          prompt: {
            totalByteCount: 0,
            includedBodyByteCount: 0,
            bodyBudgetBytes: 1024,
            sections: [
              {
                category: PREVIEW_PROMPT_CATEGORIES.PRIOR_CONTEXT,
                byteCount: 0,
                lineCount: null,
                tokenEstimate: 0,
                chunkIndex: 0,
                contentHash: null,
                truncationReason: PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE,
              },
            ],
          },
        },
      ],
    };
    openPreview({ kind: "step", stepIndex: 0 }, placeholderPreview);

    const { container } = render(
      <DryRunModal scope={{ kind: "step", stepIndex: 0 }} />
    );
    await user.click(screen.getByRole("tab", { name: "Payload" }));

    expect(screen.getByText("Prior context · chunk 1")).toBeInTheDocument();
    expect(
      screen.getByText(
        PREVIEW_TRUNCATION_REASON_COPY[
          PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE
        ]
      )
    ).toBeInTheDocument();
    expect(container.querySelector(".codicon-warning")).not.toBeInTheDocument();
    expect(container.querySelector(".text-warning-fg")).not.toBeInTheDocument();
  });

  it("keeps warning styling for content omitted by preview limits", async () => {
    const user = userEvent.setup();
    const warningPreview: WorkflowExecutionPreview = {
      ...preview,
      steps: [
        {
          ...preview.steps[0],
          prompt: {
            ...preview.steps[0].prompt!,
            sections: [
              {
                ...preview.steps[0].prompt!.sections[0],
                truncationReason: PREVIEW_TRUNCATION_REASONS.OVER_INLINE_CAP,
              },
              {
                ...preview.steps[0].prompt!.sections[0],
                chunkIndex: 1,
                truncationReason: PREVIEW_TRUNCATION_REASONS.BODY_BUDGET,
              },
            ],
          },
        },
      ],
    };
    openPreview({ kind: "step", stepIndex: 0 }, warningPreview);

    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);
    await user.click(screen.getByRole("tab", { name: "Payload" }));

    expect(
      screen.getByText(
        PREVIEW_TRUNCATION_REASON_COPY[
          PREVIEW_TRUNCATION_REASONS.OVER_INLINE_CAP
        ]
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        PREVIEW_TRUNCATION_REASON_COPY[PREVIEW_TRUNCATION_REASONS.BODY_BUDGET]
      )
    ).toBeInTheDocument();
    expect(document.querySelectorAll(".codicon-warning")).toHaveLength(2);
    expect(document.querySelectorAll(".text-warning-fg")).toHaveLength(2);
  });

  it("renders Excerpts instead of the raw inline-reference category", async () => {
    const user = userEvent.setup();
    const excerptPreview: WorkflowExecutionPreview = {
      ...preview,
      steps: [
        {
          ...preview.steps[0],
          prompt: {
            ...preview.steps[0].prompt!,
            sections: [
              {
                ...preview.steps[0].prompt!.sections[0],
                category: PREVIEW_PROMPT_CATEGORIES.INLINE_REFERENCE,
              },
            ],
          },
        },
      ],
    };
    openPreview({ kind: "step", stepIndex: 0 }, excerptPreview);

    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);
    await user.click(screen.getByRole("tab", { name: "Payload" }));

    expect(screen.getByText("Excerpts · chunk 1")).toBeInTheDocument();
    expect(screen.queryByText(/inline-reference/)).not.toBeInTheDocument();
  });

  it("copies the redacted command and categorized payload", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWriteText },
    });
    openPreview({ kind: "step", stepIndex: 0 });
    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    const copyCommand = screen.getByRole("button", { name: "Copy command" });
    expect(copyCommand).not.toBeDisabled();
    await user.click(copyCommand);
    expect(clipboardWriteText).toHaveBeenLastCalledWith(
      "& 'claude' '--print' [REDACTED]"
    );

    await user.click(screen.getByRole("button", { name: "Copy payload" }));
    expect(clipboardWriteText).toHaveBeenLastCalledWith("redacted prompt body");
  });

  it("reconstructs the payload copy as plain expanded text, not the raw DTO", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWriteText },
    });
    openPreview(
      { kind: "step", stepIndex: 0 },
      {
        ...preview,
        steps: [
          {
            ...preview.steps[0],
            prompt: {
              totalByteCount: 256,
              includedBodyByteCount: 96,
              bodyBudgetBytes: 1024,
              sections: [
                {
                  category: "agent-instructions",
                  byteCount: 32,
                  lineCount: 1,
                  tokenEstimate: 8,
                  chunkIndex: 0,
                  contentHash: "hash-1",
                  body: "You are a helpful agent.",
                },
                {
                  category: "file-reference",
                  byteCount: 0,
                  lineCount: null,
                  tokenEstimate: 10,
                  chunkIndex: 1,
                  contentHash: null,
                  truncationReason: "reference",
                  path: "C:/workspace/README.md",
                  providerReference: "@README.md",
                },
                {
                  category: "inline-reference",
                  byteCount: 5000,
                  lineCount: 200,
                  tokenEstimate: 1200,
                  chunkIndex: 2,
                  contentHash: "hash-2",
                  truncationReason: "over-inline-cap",
                },
              ],
            },
          },
          ...preview.steps.slice(1),
        ],
      }
    );
    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    await user.click(screen.getByRole("button", { name: "Copy payload" }));
    expect(clipboardWriteText).toHaveBeenLastCalledWith(
      [
        "You are a helpful agent.",
        "@README.md",
        "[Excerpts omitted: Preview only: this chunk's body is hidden because it exceeds the inline content cap. The harness still receives it in full via the referenced file.]",
      ].join("\n\n")
    );
  });

  it("toggles the command shell and copies the re-rendered text, without touching the DTO's own rendering", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWriteText },
    });
    openPreview({ kind: "step", stepIndex: 0 });
    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    await user.click(screen.getByRole("tab", { name: "Command" }));
    expect(
      screen.getByText("& 'claude' '--print' [REDACTED]")
    ).toBeInTheDocument();
    expect(screen.getByText("(PowerShell)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Command Prompt" }));
    expect(screen.getByText("(Command Prompt)")).toBeInTheDocument();
    expect(
      screen.queryByText("& 'claude' '--print' [REDACTED]")
    ).not.toBeInTheDocument();
    expect(screen.getByText('^"claude^" ^"--print^"')).toBeInTheDocument();

    const copyCommand = screen.getByRole("button", { name: "Copy command" });
    await user.click(copyCommand);
    expect(clipboardWriteText).toHaveBeenLastCalledWith(
      '^"claude^" ^"--print^"'
    );

    await user.click(screen.getByRole("button", { name: "PowerShell" }));
    expect(
      screen.getByText("& 'claude' '--print' [REDACTED]")
    ).toBeInTheDocument();
  });

  it("summarizes multiline command previews while keeping the full text in the title", async () => {
    const user = userEvent.setup();
    const script = "echo first\necho second";
    const displayCommand = "/bin/sh -c 'echo first\necho second'";
    const multilinePreview: WorkflowExecutionPreview = {
      ...preview,
      steps: preview.steps.map((step) =>
        step.stepIndex === 1
          ? {
              ...step,
              command: {
                ...step.command!,
                args: ["-c", script],
                displayCommand,
              },
            }
          : step
      ),
    };
    openPreview({ kind: "step", stepIndex: 1 }, multilinePreview);
    render(<DryRunModal scope={{ kind: "step", stepIndex: 1 }} />);

    await user.click(screen.getByRole("tab", { name: "Command" }));

    const command = document.querySelector("pre[title]");
    expect(command).not.toBeNull();
    expect(command?.getAttribute("title")).toBe(displayCommand);
    expect(command).toHaveTextContent("/bin/sh -c 'echo first …");
    expect(command).not.toHaveTextContent("echo second");
  });

  it("does not offer a shell toggle for a script step's POSIX command", async () => {
    const user = userEvent.setup();
    openPreview({ kind: "step", stepIndex: 1 });
    render(<DryRunModal scope={{ kind: "step", stepIndex: 1 }} />);

    await user.click(screen.getByRole("tab", { name: "Command" }));
    expect(
      screen.queryByRole("button", { name: "PowerShell" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Command Prompt" })
    ).not.toBeInTheDocument();
  });

  it("does not render for a different store scope", () => {
    openPreview({ kind: "workflow" });

    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the displayed plan byte-identical until Refresh is pressed", async () => {
    const user = userEvent.setup();
    const address = {
      workflowKey: "workflow-a" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    } as const;
    openPreview({ kind: "workflow" });
    render(<DryRunModal scope={{ kind: "workflow" }} />);

    const before = screen.getByRole("dialog").textContent;
    act(() => {
      useExecutionPreviewStore.getState().observeDefinitionRevision(address, 2);
    });

    expect(screen.getByText("Definition changed —")).toBeInTheDocument();
    const afterBanner = screen
      .getByRole("dialog")
      .textContent?.replace("Definition changed —Refresh", "");
    expect(afterBanner).toBe(before);
    expect(sendMessage).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Refresh" }));

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: { kind: "workflow" } })
    );
  });

  it("shows substituted workflow and worktree values next to their fields", () => {
    openPreview(
      { kind: "workflow" },
      {
        ...preview,
        worktree: {
          mode: WORKTREE_MODES.NAMED,
          eligible: true,
          origin: WORKTREE_CONFIG_ORIGINS.AUTHORED,
          branch: "fix/1234",
          base: "main",
          setupCommand: "npm ci -- web",
          plannedDirectory: "/repo/fix",
          plannedDirectoryIsExact: false,
        },
        substitutions: [
          { path: "maxSteps", authored: "{{limit}}", value: "5" },
          {
            path: "worktree.branch",
            authored: "fix/{{issue}}",
            value: "fix/1234",
          },
          {
            path: "worktree.setup",
            authored: "npm ci -- {{pkg}}",
            value: "npm ci -- web",
          },
        ],
      }
    );

    render(<DryRunModal scope={{ kind: "workflow" }} />);

    expect(screen.getByText("Branch").nextElementSibling).toHaveTextContent(
      "fix/1234← fix/{{issue}}"
    );
    expect(
      screen.getByText("Setup command").nextElementSibling
    ).toHaveTextContent("npm ci -- web← npm ci -- {{pkg}}");
    expect(screen.getByText("Base").nextElementSibling).toHaveTextContent(
      /^main$/
    );
    expect(screen.getByText("Substituted workflow fields")).toBeInTheDocument();
    expect(screen.getByText("maxSteps").nextElementSibling).toHaveTextContent(
      "{{limit}} → becomes 5"
    );
  });

  it("shows a step's substituted values in its summary", () => {
    openPreview(
      { kind: "step", stepIndex: 0 },
      {
        ...preview,
        steps: [
          {
            ...preview.steps[0],
            resolvedProperties: {
              ...preview.steps[0].resolvedProperties,
              model: "opus",
            },
            substitutions: [
              { path: "model", authored: "{{model}}", value: "opus" },
              { path: "timeoutSec", authored: "{{timeout}}", value: "30" },
            ],
          },
        ],
      }
    );

    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    expect(screen.getByText("Model").nextElementSibling).toHaveTextContent(
      "opus← {{model}}"
    );
    expect(screen.getByText("Substituted fields")).toBeInTheDocument();
    expect(screen.getByText("timeoutSec").nextElementSibling).toHaveTextContent(
      "{{timeout}} → becomes 30"
    );
  });

  it("shows variable substitution failures as blockers instead of failing the preview", () => {
    openPreview(
      { kind: "workflow" },
      {
        ...preview,
        steps: [preview.steps[0]],
        substitutionBlockers: [
          {
            stepIndex: 1,
            message:
              'steps[1].timeoutSec: variable "timeout" is "soon", expected a number greater than 0.',
          },
        ],
      }
    );

    render(<DryRunModal scope={{ kind: "workflow" }} />);

    const alert = screen.getByRole("alert", {
      name: "Variable substitution blockers",
    });
    expect(alert).toHaveTextContent(
      'Step 2 blocked: steps[1].timeoutSec: variable "timeout" is "soon", expected a number greater than 0.'
    );
    expect(screen.getByText("Workflow summary")).toBeInTheDocument();
  });

  it("shows a run-start blocker in step scope, where no step preview exists", () => {
    openPreview(
      { kind: "step", stepIndex: 0 },
      {
        ...preview,
        steps: [],
        substitutionBlockers: [
          { message: 'harness: variable "h" is "nope", expected a harness.' },
        ],
      }
    );

    render(<DryRunModal scope={{ kind: "step", stepIndex: 0 }} />);

    expect(
      screen.getByRole("alert", { name: "Variable substitution blockers" })
    ).toHaveTextContent('Run start blocked: harness: variable "h" is "nope"');
  });

  describe("workflow steps", () => {
    const fileChild: WorkflowExecutionPreview["steps"][number] = {
      ...preview.steps[1],
      stepIndex: 2,
      stepName: undefined,
      type: PREVIEW_STEP_TYPES.WORKFLOW,
      command: undefined,
      diagnostics: [],
      subWorkflow: {
        source: SUB_WORKFLOW_SOURCE_KINDS.FILE,
        workflowPath: "flows/verify.ctrlyoke.yaml",
      },
    };
    const inlineLane: WorkflowExecutionPreview["steps"][number] = {
      ...preview.steps[0],
      stepIndex: 3,
      stepName: "Lint lane",
      subWorkflow: {
        source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
        childName: "Lint lane",
        worktree: {
          mode: WORKTREE_MODES.NAMED,
          origin: WORKTREE_CONFIG_ORIGINS.AUTHORED,
          branch: "lane/lint",
          eligible: true,
          plannedDirectoryIsExact: false,
        },
      },
    };
    const withChildren: WorkflowExecutionPreview = {
      ...preview,
      steps: [...preview.steps, fileChild, inlineLane],
    };

    it("expands nested inline workflows recursively, including a final-only child", async () => {
      const user = userEvent.setup();
      const finalChild: WorkflowExecutionPreview["steps"][number] = {
        ...inlineLane,
        stepName: "Inner workflow",
        type: PREVIEW_STEP_TYPES.WORKFLOW,
        subWorkflow: {
          source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
          childName: "Inner workflow",
          nested: {
            summary: "Inline workflow: final step only",
            queueStepCount: 0,
            finalStepOnly: true,
            steps: [],
            finalStep: { ...preview.steps[1], stepName: "Final child" },
            parallelGroups: [],
            parallelGroupPreflights: [],
          },
        },
      };
      const parent: WorkflowExecutionPreview["steps"][number] = {
        ...inlineLane,
        type: PREVIEW_STEP_TYPES.WORKFLOW,
        subWorkflow: {
          source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
          childName: "Outer workflow",
          nested: {
            summary: "Inline workflow: 2 steps",
            queueStepCount: 2,
            finalStepOnly: false,
            steps: [
              { ...preview.steps[0], stepName: "First child" },
              finalChild,
            ],
            parallelGroups: [],
            parallelGroupPreflights: [],
          },
        },
      } as const;
      openPreview(
        { kind: "step", stepIndex: 3 },
        { ...preview, steps: [parent] }
      );
      render(<DryRunModal scope={{ kind: "step", stepIndex: 3 }} />);

      const outer = screen.getByText("Runs Inline workflow: 2 steps", {
        selector: "summary",
      });
      expect(outer.parentElement).not.toHaveAttribute("open");
      expect(screen.queryByText("First child")).not.toBeVisible();
      await user.click(outer);
      expect(screen.getByText("First child")).toBeVisible();
      const inner = screen.getByText("Runs Inline workflow: final step only", {
        selector: "summary",
      });
      expect(inner.parentElement).not.toHaveAttribute("open");
      await user.click(inner);
      expect(screen.getByText("Final child")).toBeVisible();
    });

    it("lists a file child as 'Runs <file>' in the rail and the timeline", () => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        width: 800,
        height: 400,
        x: 0,
        y: 0,
        top: 0,
        right: 800,
        bottom: 400,
        left: 0,
        toJSON: () => ({}),
      });
      openPreview({ kind: "workflow" }, withChildren);

      render(<DryRunModal scope={{ kind: "workflow" }} />);

      const label = formatSubWorkflowRunsLabel("flows/verify.ctrlyoke.yaml");
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
      expect(screen.getByLabelText(`Step 3: ${label}`)).toBeInTheDocument();
    });

    it("shows a file child's step as the file it runs, with no tabs", () => {
      openPreview({ kind: "step", stepIndex: 2 }, withChildren);

      render(<DryRunModal scope={{ kind: "step", stepIndex: 2 }} />);

      const panel = screen.getByTestId("dry-run-file-child");
      expect(panel).toHaveTextContent(
        formatSubWorkflowRunsLabel("flows/verify.ctrlyoke.yaml")
      );
      expect(panel).toHaveTextContent(
        SUB_WORKFLOW_DASHBOARD_LABELS.previewFileNote
      );
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
      expect(screen.queryByText("Resolved execution")).not.toBeInTheDocument();
    });

    it("shows an inline lane as its wrapped step plus its own worktree", () => {
      openPreview({ kind: "step", stepIndex: 3 }, withChildren);

      render(<DryRunModal scope={{ kind: "step", stepIndex: 3 }} />);

      // The wrapped prompt keeps the ordinary step tabs and summary.
      expect(screen.getByRole("tab", { name: "Command" })).toBeInTheDocument();
      expect(screen.getByText("Resolved execution")).toBeInTheDocument();
      expect(screen.getByTestId("dry-run-worktree-badge")).toHaveTextContent(
        "lane/lint"
      );
      const child = screen.getByTestId("dry-run-inline-child");
      expect(child).toHaveTextContent(
        SUB_WORKFLOW_DASHBOARD_LABELS.previewInlineNote
      );
      expect(child).toHaveTextContent(
        SUB_WORKFLOW_DASHBOARD_LABELS.worktreeTitle
      );
      expect(within(child).getByText("Branch").parentElement).toHaveTextContent(
        "Branchlane/lint"
      );
    });

    it("shows no worktree note for an inline child in the parent's checkout", () => {
      openPreview(
        { kind: "step", stepIndex: 3 },
        {
          ...preview,
          steps: [
            {
              ...inlineLane,
              subWorkflow: {
                source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
                childName: "Lint lane",
              },
            },
          ],
        }
      );

      render(<DryRunModal scope={{ kind: "step", stepIndex: 3 }} />);

      expect(screen.getByTestId("dry-run-inline-child")).not.toHaveTextContent(
        SUB_WORKFLOW_DASHBOARD_LABELS.worktreeTitle
      );
      expect(
        screen.queryByTestId("dry-run-worktree-badge")
      ).not.toBeInTheDocument();
    });
  });
});
