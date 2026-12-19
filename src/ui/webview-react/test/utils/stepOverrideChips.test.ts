import { describe, expect, it } from "vitest";
import {
  EXECUTION_MODES,
  HARNESS_IDS,
  MCP_SERVER_IDS,
  PERMISSION_MODES,
  PRIOR_CONTEXT_KEYWORDS,
  SESSION_ID_SENTINELS,
  STEP_TYPES,
  TOAST_LEVEL_MODES,
  EDITOR_FONT_SIZE_VSCODE,
} from "@root/types/DashboardConstants";
import type { PromptStep } from "@root/types/WebviewMessageTypes";
import type { GlobalSettings, WorkflowProperties } from "@store/settingsStore";
import type { WorkflowStep } from "@store/workflowStore";
import {
  buildStepOverrideChips,
  formatSessionIdPreview,
  isConcreteSessionId,
} from "@utils/stepOverrideChips";

const SESSION_ID = "3f2a9c1e-1111-2222-3333-444455556666";

const globalSettings: GlobalSettings = {
  toastLevel: TOAST_LEVEL_MODES.ALL,
  harness: HARNESS_IDS.CLAUDE_CLI,
  model: "settings-model",
  harnessDefaultModels: { [HARNESS_IDS.CLAUDE_CLI]: "settings-model" },
  harnessDefaultAdditionalArgs: {},
  agent: "",
  skills: [],
  secrets: [],
  executionMode: EXECUTION_MODES.INTERACTIVE,
  maxSteps: 100,
  effectiveParallelGroupWidth: 6,
  resumeSession: false,
  mcpServers: [MCP_SERVER_IDS.CTRLYOKE],
  hooks: [],
  autoFocusOutputOnExecution: false,
  toolPermissions: {
    mode: PERMISSION_MODES.ALLOW_ALL,
    allowedTools: [],
    deniedTools: [],
  },
  respectGitignore: true,
  autoExpandEditorWhenTyping: false,
  atomicContextReferences: false,
  outputVirtualizationRowThreshold: 200,
  collapsedToolOutputLineCount: 10,
  confirmDeleteOperations: true,
  confirmResetOperations: true,
  confirmContinuationDiscardOperations: true,
  confirmRerunOperations: "exceptFavorites",
  hideGitIgnoredFiles: false,
  wordWrap: true,
  outputHiddenEventKinds: [],
  outputFontSize: 13,
  editorFontSize: EDITOR_FONT_SIZE_VSCODE,
  isMultiRoot: false,
  priorContext: PRIOR_CONTEXT_KEYWORDS.PREVIOUS,
  workspaceRoot: "",
  defaultErrorBehavior: null,
  worktreePresets: {},
  defaultWorktreePresets: [],
  defaultStepPresets: [],
  conditionPresets: {},
  stepPresets: {},
  defaultConditions: [],
  defaultEndCondition: null,
  defaultPreCondition: null,
  defaultUsageGuard: null,
  sandbox: false,
  sandboxMode: "workspace-write",
  harnessDefaultReasoningEfforts: {},
  settingSources: {},
};

/** A reply draft as `buildReplyPropertyValues` writes it under the settings above. */
const replyStep: PromptStep = {
  prompt: "follow up",
  harness: HARNESS_IDS.CLAUDE_CLI,
  model: "settings-model",
  executionMode: EXECUTION_MODES.INTERACTIVE,
  agent: null,
  skills: null,
  secrets: null,
  mcpServers: [MCP_SERVER_IDS.CTRLYOKE],
  hooks: null,
  additionalArgs: null,
  toolPermissions: {
    mode: PERMISSION_MODES.ALLOW_ALL,
    allowedTools: [],
    deniedTools: [],
  },
  endCondition: null,
  preCondition: null,
  errorBehavior: null,
  priorContext: PRIOR_CONTEXT_KEYWORDS.NONE,
  resumeSession: true,
  sessionId: SESSION_ID,
};

function labels(
  step: WorkflowStep,
  workflowProperties: WorkflowProperties = {},
  settings: GlobalSettings = globalSettings
): string[] {
  return buildStepOverrideChips(step, workflowProperties, settings).map(
    (chip) => chip.label
  );
}

describe("buildStepOverrideChips", () => {
  it("shows an explicit sandbox override", () => {
    expect(labels({ prompt: "p", sandbox: true })).toContain("sandbox: on");
    expect(labels({ prompt: "p", sandbox: null })).toContain("sandbox: none");
    // Off is the shipped default, so it only shows against an inherited On.
    expect(labels({ prompt: "p", sandbox: false })).not.toContain(
      "sandbox: off"
    );
    expect(
      labels({ prompt: "p", sandbox: false }, { sandbox: true })
    ).toContain("sandbox: off");
    expect(labels({ prompt: "p", sandboxMode: "read-only" })).toContain(
      "sandbox mode: read-only"
    );
  });
  it("shows an explicit effort override, with Harness default distinct from No reasoning", () => {
    expect(labels({ prompt: "p", reasoningEffort: "high" })).toContain(
      "effort: high"
    );
    expect(labels({ prompt: "p", reasoningEffort: "none" })).toContain(
      "effort: no reasoning"
    );
    expect(
      labels({ prompt: "p", reasoningEffort: null }, { reasoningEffort: "low" })
    ).toContain("effort: harness default");
    expect(
      labels({ prompt: "p" }, { reasoningEffort: "low" }).some((label) =>
        label.startsWith("effort")
      )
    ).toBe(false);
  });

  it("collapses a reply to a session chip plus the values that really differ", () => {
    const chips = buildStepOverrideChips(replyStep, {}, globalSettings);

    expect(chips.map((chip) => chip.label)).toEqual([
      formatSessionIdPreview(SESSION_ID),
      "ctx: none",
    ]);
    expect(chips[0]).toMatchObject({ icon: "reply" });
    expect(chips[0].title).toContain(SESSION_ID);
    expect(chips[0].title).toContain("agent: none");
    expect(chips[0].title).toContain("MCP[ctrlyoke]");
    expect(chips[0].title).toContain("perms:");
  });

  it("brings a pinned chip back once the inherited value moves away", () => {
    expect(labels(replyStep, { agent: "reviewer" })).toContain("agent: none");
    expect(
      labels(replyStep, {
        toolPermissions: {
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: [],
          deniedTools: [],
        },
      })
    ).toContainEqual(expect.stringMatching(/^perms: /));
    expect(
      labels(replyStep, { executionMode: EXECUTION_MODES.HEADLESS })
    ).toContain("Interactive");
  });

  it("shows overrides that differ from the inherited value", () => {
    expect(
      labels({
        prompt: "p",
        agent: "agents/reviewer.md",
        skills: ["a", "b"],
        additionalArgs: "--verbose",
        mcpServers: null,
      })
    ).toEqual([
      "agent: reviewer.md",
      "skills: 2",
      "MCP: none",
      "args: --verbose",
    ]);
  });

  it("keeps the resume chip when no concrete session is pinned", () => {
    expect(labels({ prompt: "p", resumeSession: true })).toEqual(["resume"]);
    expect(
      labels({
        prompt: "p",
        resumeSession: true,
        sessionId: SESSION_ID_SENTINELS.FINAL_STEP,
      })
    ).toEqual(["resume"]);
    expect(labels({ prompt: "p", resumeSession: false })).toEqual([]);
  });

  it("hides a disabled end condition unless something would otherwise run", () => {
    expect(labels({ prompt: "p", endCondition: null })).toEqual([]);
    expect(
      labels(
        { prompt: "p", endCondition: null },
        {
          endCondition: { script: "check.js" },
        }
      )
    ).toEqual(["ec: disabled"]);
  });

  it("only shows execution mode for script steps", () => {
    expect(
      labels({
        type: STEP_TYPES.SCRIPT,
        script: "build.sh",
        executionMode: EXECUTION_MODES.HEADLESS,
      } as WorkflowStep)
    ).toEqual(["Headless"]);
  });
});

describe("buildStepOverrideChips for workflow steps", () => {
  const workflowStep = (
    workflow: unknown,
    extra: Record<string, unknown> = {}
  ): WorkflowStep =>
    ({ type: STEP_TYPES.WORKFLOW, workflow, ...extra }) as WorkflowStep;

  it("shows onFail: continue, and nothing for the stopWorkflow default", () => {
    expect(labels(workflowStep("child.yaml", { onFail: "continue" }))).toEqual([
      "on fail: continue",
    ]);
    expect(
      labels(workflowStep("child.yaml", { onFail: "stopWorkflow" }))
    ).toEqual([]);
  });

  it("gives a file child no chips for what the file itself sets", () => {
    expect(labels(workflowStep("child.yaml"))).toEqual([]);
  });

  it("shows a shorthand's own overrides against the parent's inherited values", () => {
    const shorthand = workflowStep({
      prompt: "review",
      agent: "agents/reviewer.md",
      endCondition: { script: "check.js" },
    });
    expect(labels(shorthand)).toEqual(["agent: reviewer.md", "ec: check.js"]);
    // The same agent on the parent inherits to the child: no chip.
    expect(labels(shorthand, { agent: "agents/reviewer.md" })).toEqual([
      "ec: check.js",
    ]);
  });

  it("shows a full definition's root overrides, not its steps'", () => {
    expect(
      labels(
        workflowStep({
          agent: "agents/lead.md",
          steps: [{ prompt: "a", agent: "agents/other.md" }],
        })
      )
    ).toEqual(["agent: lead.md"]);
  });

  it("shows maxSteps and usageGuard only when they differ from what the child would use", () => {
    expect(labels(workflowStep({ prompt: "p", maxSteps: 100 }))).toEqual([]);
    expect(
      labels(workflowStep({ prompt: "p", maxSteps: 100 }), { maxSteps: 20 })
    ).toEqual(["max steps: 100"]);
    expect(labels(workflowStep({ prompt: "p", maxSteps: -1 }))).toEqual([
      "max steps: unlimited",
    ]);
    expect(labels(workflowStep({ prompt: "p", usageGuard: null }))).toEqual([]);
    expect(
      labels(
        workflowStep({ prompt: "p", usageGuard: { pauseAtPercentUsed: 80 } })
      )
    ).toEqual(["usage guard: 80%"]);
  });
});

describe("isConcreteSessionId", () => {
  it("rejects step numbers, sentinels and blanks", () => {
    expect(isConcreteSessionId(SESSION_ID)).toBe(true);
    expect(isConcreteSessionId(3)).toBe(false);
    expect(isConcreteSessionId("3")).toBe(false);
    expect(isConcreteSessionId(SESSION_ID_SENTINELS.FINAL_STEP)).toBe(false);
    expect(isConcreteSessionId("")).toBe(false);
    expect(isConcreteSessionId(undefined)).toBe(false);
  });
});
