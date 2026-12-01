import { describe, it, expect, beforeEach } from "vitest";
import {
  useEditorStore,
  captureInlineEditorDraft,
  restoreInlineEditorDraft,
  PROPERTY_DEFAULTS,
  END_CONDITION_DEFAULTS,
  getBulkDisplayValue,
  MIXED_VALUE,
} from "@store/editorStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import {
  FINAL_STEP_PHASES,
  PROMPT_EDITOR_INSERT_MODES,
} from "@/types/messages";
import {
  PROMPT_HISTORY_KINDS,
  STEP_TYPES,
  SUB_WORKFLOW_EDITOR_FORMS,
} from "@root/types/DashboardConstants";
import { usePromptHistoryStore } from "@store/promptHistoryStore";
import type { PromptStep } from "@/types/messages";
import type { ScriptStep } from "@root/types/WebviewMessageTypes";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function store() {
  return useEditorStore.getState();
}

function makePromptStep(overrides: Partial<PromptStep> = {}): PromptStep {
  return {
    prompt: "Do something useful",
    name: "My Prompt",
    harness: "claude-cli",
    model: "claude-opus-4",
    ...overrides,
  };
}

function makeScriptStep(overrides: Partial<ScriptStep> = {}): ScriptStep {
  return {
    type: STEP_TYPES.SCRIPT,
    script: "npm test",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Reset between tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  store().resetEditor();
  useUiStore.getState().setEditorCollapsed(false);
});

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

describe("initial state", () => {
  it("starts in new prompt mode", () => {
    expect(store().selectionTarget.kind).toBe("newPrompt");
    expect(store().selectedPromptIndex).toBeNull();
    expect(store().isNewPromptMode()).toBe(true);
    expect(store().isEditMode()).toBe(false);
  });

  it("starts with empty prompt text and clean state", () => {
    expect(store().promptText).toBe("");
    expect(store().stepEnabled).toBe(true);
    expect(store().isDirty).toBe(false);
    expect(store().hasContent()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Content updates
// ---------------------------------------------------------------------------

describe("setPromptText", () => {
  it("updates promptText and marks dirty", () => {
    store().setPromptText("Analyze the codebase");
    expect(store().promptText).toBe("Analyze the codebase");
    expect(store().isDirty).toBe(true);
    expect(store().hasContent()).toBe(true);
  });

  it("hasContent returns false for whitespace-only text", () => {
    store().setPromptText("   ");
    expect(store().hasContent()).toBe(false);
  });
});

describe("setPromptName", () => {
  it("updates promptName and marks dirty", () => {
    store().setPromptName("Step 1");
    expect(store().promptName).toBe("Step 1");
    expect(store().isDirty).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Property updates
// ---------------------------------------------------------------------------

describe("setProperty", () => {
  it("updates a single property and marks dirty", () => {
    store().setProperty("harness", "copilot-cli");
    expect(store().properties.harness).toBe("copilot-cli");
    expect(store().isDirty).toBe(true);
  });

  it("does not affect other properties", () => {
    store().setProperty("model", "gpt-5");
    expect(store().properties.harness).toBe(PROPERTY_DEFAULTS.harness);
    expect(store().properties.model).toBe("gpt-5");
  });
});

describe("setProperties", () => {
  it("merges multiple properties at once", () => {
    store().setProperties({ harness: "claude-cli", model: "claude-opus-4" });
    expect(store().properties.harness).toBe("claude-cli");
    expect(store().properties.model).toBe("claude-opus-4");
    expect(store().isDirty).toBe(true);
  });
});

describe("resetProperties", () => {
  it("resets properties back to defaults", () => {
    store().setProperty("harness", "claude-cli");
    store().setProperty("model", "gpt-5");
    store().resetProperties();
    expect(store().properties).toEqual(PROPERTY_DEFAULTS);
  });
});

describe("reply to step editor state", () => {
  const replyProperties = {
    ...PROPERTY_DEFAULTS,
    harness: "claude-cli",
    model: "claude-sonnet-4",
    resumeSession: true,
    sessionId: "session-123",
  };

  const reply = {
    properties: replyProperties,
    sessionId: "session-123",
    harness: "claude-cli" as const,
    sourceLabel: "Step 3",
  };

  it("preserves an in-progress edit in pendingEdits", () => {
    store().enterEditMode(0, makePromptStep());
    store().setPromptText("Unsaved edit");

    store().startReplyToStep(reply);

    expect(store().pendingEdits["queue:0"]?.promptText).toBe("Unsaved edit");
    expect(store().isNewPromptMode()).toBe(true);
  });

  it("keeps promptText and replaces properties wholesale", () => {
    store().setPromptText("Existing follow-up text");
    store().setProperty("additionalArgs", "--stale");

    store().startReplyToStep(reply);

    expect(store().promptText).toBe("Existing follow-up text");
    expect(store().properties).toEqual(replyProperties);
    expect(store().properties.additionalArgs).toBeUndefined();
    expect(store().replyContext?.sessionId).toBe("session-123");
    expect(store().isDirty).toBe(true);
  });

  it("Cancel restores prior properties and step type but keeps promptText", () => {
    store().setPromptText("Keep this question");
    store().setStepType(STEP_TYPES.SCRIPT);
    store().setProperty("model", "before-reply");
    const previousProperties = { ...store().properties };

    store().startReplyToStep(reply);
    store().setPromptText("Edited after reply");
    store().cancelReplyToStep();

    expect(store().properties).toEqual(previousProperties);
    expect(store().stepType).toBe(STEP_TYPES.SCRIPT);
    expect(store().promptText).toBe("Edited after reply");
    expect(store().replyContext).toBeNull();
  });

  it("keeps the first snapshot when a second reply is started", () => {
    store().setProperty("model", "original-model");
    const previousProperties = { ...store().properties };
    store().startReplyToStep(reply);
    store().startReplyToStep({
      ...reply,
      sessionId: "session-456",
      properties: { ...replyProperties, sessionId: "session-456" },
      sourceLabel: "Final step",
    });

    expect(store().replyContext?.previous.properties).toEqual(
      previousProperties
    );
    expect(store().replyContext?.sessionId).toBe("session-456");
    store().cancelReplyToStep();
    expect(store().properties).toEqual(previousProperties);
  });

  it.each([
    ["harness", "harness", "codex-cli"],
    ["Session ID", "sessionId", "other-session"],
    ["Resume Session", "resumeSession", false],
  ] as const)(
    "clears reply context when %s no longer matches",
    (_label, key, value) => {
      store().startReplyToStep(reply);
      store().setProperty(key, value);
      expect(store().replyContext).toBeNull();
    }
  );

  it("clears reply context when setProperties breaks the match", () => {
    store().startReplyToStep(reply);
    store().setProperties({ sessionId: "other-session" });
    expect(store().replyContext).toBeNull();
  });

  it("keeps reply context when another property changes", () => {
    store().startReplyToStep(reply);
    store().setProperty("model", "new-model");
    expect(store().replyContext?.sessionId).toBe("session-123");
  });

  it("clears reply context when properties reset to inherit", () => {
    store().startReplyToStep(reply);
    store().resetProperties();
    expect(store().replyContext).toBeNull();
  });

  it("clears reply context when the editor resets", () => {
    store().startReplyToStep(reply);
    store().resetEditor();
    expect(store().replyContext).toBeNull();
  });

  it("preserves the reply draft across an edit-mode round trip", () => {
    store().setPromptText("Follow-up");
    store().startReplyToStep(reply);
    store().enterEditMode(0, makePromptStep());

    expect(store().replyContext).toBeNull();
    expect(store().savedNewPromptState?.replyContext?.sessionId).toBe(
      "session-123"
    );
    store().deselect();

    expect(store().replyContext?.sessionId).toBe("session-123");
    expect(store().promptText).toBe("Follow-up");
  });

  it("preserves reply context in VS Code state", () => {
    let vscodeState: unknown;
    const vscode = {
      getState: () => vscodeState,
      setState: (state: unknown) => {
        vscodeState = state;
      },
      postMessage: () => undefined,
    };
    store().startReplyToStep(reply);
    store().saveToVsCodeState(vscode);
    store().resetEditor();

    expect(store().restoreFromVsCodeState(vscode)).toBe(true);
    expect(store().replyContext?.sessionId).toBe("session-123");
    expect(store().properties).toEqual(replyProperties);
  });

  it("expands the editor when starting a reply while collapsed", () => {
    useUiStore.getState().setEditorCollapsed(true);
    store().startReplyToStep(reply);
    expect(useUiStore.getState().editorCollapsed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Taking text back into the editor (Move to Editor, Recent Prompts)
// ---------------------------------------------------------------------------

describe("moveStepToNewStepDraft", () => {
  beforeEach(() => {
    usePromptHistoryStore.setState({ entries: [] });
  });

  it("makes the step the new-prompt draft and keeps the replaced draft", () => {
    store().setPromptText("half-written");
    store().moveStepToNewStepDraft(2, makePromptStep());

    expect(store().selectionTarget.kind).toBe("newPrompt");
    expect(store().selectedPromptIndex).toBeNull();
    expect(store().savedNewPromptState).toBeNull();
    expect(store().promptText).toBe("Do something useful");
    expect(store().promptName).toBe("My Prompt");
    expect(store().properties.model).toBe("claude-opus-4");
    expect(store().isDirty).toBe(true);
    expect(usePromptHistoryStore.getState().entries).toMatchObject([
      { text: "half-written", kind: PROMPT_HISTORY_KINDS.DRAFT },
    ]);
  });

  it("takes the step's unsaved edits and the draft saved while editing it", () => {
    store().setPromptText("new-prompt draft");
    store().enterEditMode(1, makePromptStep());
    store().setPromptText("edited but not updated");
    store().deselect();
    store().enterEditMode(0, makePromptStep({ prompt: "other" }));

    store().moveStepToNewStepDraft(1, makePromptStep());

    expect(store().promptText).toBe("edited but not updated");
    expect(store().pendingEdits["queue:1"]).toBeUndefined();
    expect(usePromptHistoryStore.getState().entries[0]?.text).toBe(
      "new-prompt draft"
    );
  });

  it("moves a script step with its command", () => {
    store().moveStepToNewStepDraft(0, makeScriptStep());
    expect(store().stepType).toBe(STEP_TYPES.SCRIPT);
    expect(store().scriptCommand).toBe("npm test");
    expect(store().selectionTarget.kind).toBe("newPrompt");
  });

  it("keeps a replaced script draft through later edit-mode round trips", () => {
    store().setStepType(STEP_TYPES.SCRIPT);
    store().setScriptCommand("npm run deploy -- --prod");

    const preservedScriptDraft = store().moveStepToNewStepDraft(
      0,
      makePromptStep(),
      false
    );

    expect(preservedScriptDraft).toBe(STEP_TYPES.SCRIPT);
    expect(store().stepType).toBe(STEP_TYPES.SCRIPT);
    expect(store().scriptCommand).toBe("npm run deploy -- --prod");
    expect(store().savedNewPromptState).toBeNull();
    expect(usePromptHistoryStore.getState().entries).toMatchObject([
      { text: "Do something useful", kind: PROMPT_HISTORY_KINDS.DRAFT },
    ]);

    store().enterEditMode(1, makePromptStep({ prompt: "other" }));
    store().enterNewPromptMode();

    expect(store().stepType).toBe(STEP_TYPES.SCRIPT);
    expect(store().scriptCommand).toBe("npm run deploy -- --prod");
    expect(store().promptText).toBe("");
    expect(store().savedNewPromptState).toBeNull();
  });
});

describe("moveStepToNewStepDraft over a workflow draft", () => {
  beforeEach(() => {
    usePromptHistoryStore.setState({ entries: [] });
  });

  it("keeps a replaced workflow draft, which Recent Prompts cannot hold", () => {
    store().setStepType(STEP_TYPES.WORKFLOW);
    store().setSubWorkflowPath("workflows/verify.ctrlyoke.yaml");

    const keptDraftKind = store().moveStepToNewStepDraft(
      0,
      makePromptStep(),
      false
    );

    expect(keptDraftKind).toBe(STEP_TYPES.WORKFLOW);
    expect(store().stepType).toBe(STEP_TYPES.WORKFLOW);
    expect(store().subWorkflowPath).toBe("workflows/verify.ctrlyoke.yaml");
    expect(usePromptHistoryStore.getState().entries).toMatchObject([
      { text: "Do something useful", kind: PROMPT_HISTORY_KINDS.DRAFT },
    ]);
  });

  it("replaces an empty workflow draft", () => {
    store().setStepType(STEP_TYPES.WORKFLOW);
    expect(store().moveStepToNewStepDraft(0, makePromptStep())).toBeUndefined();
    expect(store().stepType).toBe(STEP_TYPES.PROMPT);
    expect(store().promptText).toBe("Do something useful");
  });
});

describe("loadRecentPrompt", () => {
  beforeEach(() => {
    usePromptHistoryStore.setState({ entries: [] });
  });

  it("replaces a new prompt and keeps its unsent text", () => {
    store().setPromptText("unsent");
    store().loadRecentPrompt("earlier prompt");

    expect(store().promptText).toBe("earlier prompt");
    expect(store().isDirty).toBe(true);
    expect(usePromptHistoryStore.getState().entries[0]?.text).toBe("unsent");
  });

  it("edits an existing step's text without remembering it", () => {
    store().enterEditMode(0, makePromptStep());
    store().loadRecentPrompt("earlier prompt");

    expect(store().promptText).toBe("earlier prompt");
    expect(usePromptHistoryStore.getState().entries).toEqual([]);
  });

  it("remembers dirty edits to an existing step before replacing them", () => {
    store().enterEditMode(0, makePromptStep({ prompt: "saved text" }));
    store().setPromptText("unsaved careful edit");

    store().loadRecentPrompt("earlier prompt");

    expect(store().promptText).toBe("earlier prompt");
    expect(usePromptHistoryStore.getState().entries[0]).toMatchObject({
      text: "unsaved careful edit",
      kind: PROMPT_HISTORY_KINDS.DRAFT,
    });
  });
});

describe("clearPersistedNewStepDraft", () => {
  it("removes only the draft from the shared webview state", () => {
    let vscodeState: Record<string, unknown> | undefined = {
      "ctrlyoke-ui-state": "{}",
    };
    const vscode = {
      getState: () => vscodeState,
      setState: (state: Record<string, unknown>) => {
        vscodeState = state;
      },
      postMessage: () => undefined,
    };
    store().setPromptText("draft");
    store().saveToVsCodeState(vscode);
    expect(vscodeState).toHaveProperty("editorState");

    store().clearPersistedNewStepDraft(vscode);

    expect(vscodeState).toEqual({ "ctrlyoke-ui-state": "{}" });
    expect(store().restoreFromVsCodeState(vscode)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// End condition management
// ---------------------------------------------------------------------------

describe("setEndCondition", () => {
  it("sets end condition and marks dirty", () => {
    store().setEndCondition({ script: "npm test" });
    expect(store().properties.endCondition?.script).toBe("npm test");
    expect(store().isDirty).toBe(true);
    expect(store().hasEndCondition()).toBe(true);
  });

  it("accepts null to disable end condition", () => {
    store().setEndCondition({ script: "npm test" });
    store().setEndCondition(null);
    expect(store().properties.endCondition).toBeNull();
    expect(store().hasEndCondition()).toBe(false);
  });
});

describe("updateEndConditionField", () => {
  it("updates a single field using defaults as base when none set", () => {
    store().updateEndConditionField("script", "pytest");
    expect(store().properties.endCondition?.script).toBe("pytest");
    expect(store().properties.endCondition?.maxRetries).toBe(
      END_CONDITION_DEFAULTS.maxRetries
    );
  });

  it("updates maxRetries without touching other fields", () => {
    store().setEndCondition({ script: "npm test" });
    store().updateEndConditionField("maxRetries", 3);
    expect(store().properties.endCondition?.script).toBe("npm test");
    expect(store().properties.endCondition?.maxRetries).toBe(3);
  });
});

describe("clearEndCondition", () => {
  it("sets endCondition to undefined", () => {
    store().setEndCondition({ script: "npm test" });
    store().clearEndCondition();
    expect(store().properties.endCondition).toBeUndefined();
    expect(store().hasEndCondition()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Mode switching
// ---------------------------------------------------------------------------

describe("enterEditMode", () => {
  it("switches to edit mode and loads prompt data", () => {
    const item = makePromptStep({ prompt: "Fix bugs", name: "Fix Step" });
    store().enterEditMode(0, item);

    expect(store().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 0,
    });
    expect(store().selectedPromptIndex).toBe(0);
    expect(store().promptText).toBe("Fix bugs");
    expect(store().promptName).toBe("Fix Step");
    expect(store().isEditMode()).toBe(true);
    expect(store().isNewPromptMode()).toBe(false);
  });

  it("loads harness and model properties from prompt data", () => {
    const item = makePromptStep({ harness: "codex-cli", model: "gpt-5" });
    store().enterEditMode(2, item);
    expect(store().properties.harness).toBe("codex-cli");
    expect(store().properties.model).toBe("gpt-5");
  });

  it("loads prompt-level error behavior from prompt data", () => {
    store().enterEditMode(
      1,
      makePromptStep({
        errorBehavior: {
          onError: "retry",
          maxRetries: 2,
          retryDelaySec: 1,
        },
      })
    );

    expect(store().properties.errorBehavior).toEqual({
      onError: "retry",
      maxRetries: 2,
      retryDelaySec: 1,
    });
  });

  it("normalizes legacy null error behavior to stop when loading prompt data", () => {
    store().enterEditMode(1, makePromptStep({ errorBehavior: null }));

    expect(store().properties.errorBehavior).toEqual({
      onError: "stopWorkflow",
    });
  });

  it("loads disabled state from the step payload", () => {
    store().enterEditMode(2, makePromptStep({ enabled: false }));
    expect(store().stepEnabled).toBe(false);
  });

  it("saves new-prompt draft as savedNewPromptState", () => {
    store().setPromptText("Draft text");
    store().enterEditMode(0, makePromptStep());
    expect(store().savedNewPromptState?.promptText).toBe("Draft text");
  });

  it("marks isDirty=false for a fresh (non-pending) load", () => {
    store().enterEditMode(0, makePromptStep());
    expect(store().isDirty).toBe(false);
  });
});

describe("cancelEdit", () => {
  it("returns to new prompt mode", () => {
    store().enterEditMode(0, makePromptStep());
    store().cancelEdit();
    expect(store().isNewPromptMode()).toBe(true);
    expect(store().selectedPromptIndex).toBeNull();
  });

  it("restores the saved new-prompt draft", () => {
    store().setPromptText("Draft before editing");
    store().enterEditMode(0, makePromptStep());
    store().cancelEdit();
    expect(store().promptText).toBe("Draft before editing");
  });

  it("clears the pending edit for the cancelled prompt", () => {
    // Enter edit mode, modify text, then deselect (stores pending edit), re-enter
    store().enterEditMode(0, makePromptStep());
    store().setPromptText("Unsaved change");
    store().deselect(); // stores pending edit for queue:0

    // Re-enter and cancel — should clear pending edit
    store().enterEditMode(0, makePromptStep());
    store().cancelEdit();
    expect(store().pendingEdits["queue:0"]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Dirty state
// ---------------------------------------------------------------------------

describe("setDirty / markClean", () => {
  it("setDirty sets isDirty to given value", () => {
    store().setDirty(true);
    expect(store().isDirty).toBe(true);
  });

  it("markClean sets isDirty to false", () => {
    store().setPromptText("something");
    store().markClean();
    expect(store().isDirty).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe("validateRequired", () => {
  it("returns false and sets error when promptText is empty", () => {
    const valid = store().validateRequired();
    expect(valid).toBe(false);
    expect(store().validationErrors["promptText"]).toBeTruthy();
  });

  it("returns true when promptText has content", () => {
    store().setPromptText("Analyze the codebase");
    const valid = store().validateRequired();
    expect(valid).toBe(true);
    expect(store().validationErrors).toEqual({});
  });
});

describe("setValidationError / clearValidationError", () => {
  it("adds and removes a validation error", () => {
    store().setValidationError("script", "Script path is required");
    expect(store().validationErrors["script"]).toBe("Script path is required");

    store().clearValidationError("script");
    expect(store().validationErrors["script"]).toBeUndefined();
  });
});

describe("clearAllValidationErrors", () => {
  it("removes all errors", () => {
    store().setValidationError("a", "err1");
    store().setValidationError("b", "err2");
    store().clearAllValidationErrors();
    expect(store().validationErrors).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// Queue state
// ---------------------------------------------------------------------------

describe("setHasActiveQueue", () => {
  it("toggles hasActiveQueue flag", () => {
    expect(store().hasActiveQueue).toBe(false);
    store().setHasActiveQueue(true);
    expect(store().hasActiveQueue).toBe(true);
  });
});

describe("prompt editor inserts", () => {
  it("switches script mode back to prompt mode before inserting", () => {
    store().setStepType(STEP_TYPES.SCRIPT);

    store().preparePromptEditorForInsert();

    expect(store().selectionTarget.kind).toBe("newPrompt");
    expect(store().stepType).toBe(STEP_TYPES.PROMPT);
  });

  it("switches only the wrapped step of an inline script workflow step", () => {
    store().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: { script: "npm test", worktree: { mode: "managed" } },
    } as never);

    store().preparePromptEditorForInsert();

    expect(store().stepType).toBe(STEP_TYPES.WORKFLOW);
    expect(store().subWorkflowInline).toEqual({
      kind: STEP_TYPES.PROMPT,
      worktree: { mode: "managed" },
      preserved: {},
    });
  });

  it("switches a file workflow step to a prompt step before inserting", () => {
    store().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: "workflows/verify.ctrlyoke.yaml",
    } as never);

    store().preparePromptEditorForInsert();

    expect(store().stepType).toBe(STEP_TYPES.PROMPT);
  });

  it("keeps edit mode active so an insert lands in the edited step", () => {
    store().setPromptText("Draft before editing");
    store().enterEditMode(0, makePromptStep({ prompt: "Existing prompt" }));

    store().preparePromptEditorForInsert();

    expect(store().selectionTarget.kind).toBe("queue");
    expect(store().promptText).toBe("Existing prompt");
  });

  it("queues and consumes pending insert requests", () => {
    store().enqueuePromptEditorInsert({
      requestId: "insert-1",
      references: ["@src/app.ts"],
      mode: PROMPT_EDITOR_INSERT_MODES.INSERT,
    });

    expect(store().pendingPromptEditorInserts).toHaveLength(1);

    store().consumePromptEditorInsert("insert-1");

    expect(store().pendingPromptEditorInserts).toEqual([]);
  });
});

describe("prompt editor focus requests", () => {
  it("expands a collapsed editor so it can mount and claim the request", () => {
    useUiStore.setState({ editorCollapsed: true });

    store().requestPromptEditorFocus();

    expect(useUiStore.getState().editorCollapsed).toBe(false);
    expect(store().pendingPromptEditorFocus).not.toBeNull();
  });

  it("consumes only the request it was handed", () => {
    store().requestPromptEditorFocus();
    const stale = store().pendingPromptEditorFocus ?? -1;
    store().requestPromptEditorFocus();

    store().consumePromptEditorFocus(stale);
    expect(store().pendingPromptEditorFocus).not.toBeNull();

    store().consumePromptEditorFocus(stale + 1);
    expect(store().pendingPromptEditorFocus).toBeNull();
  });
});

describe("step enabled state", () => {
  it("preserves a toggled enabled state in pending edits", () => {
    store().enterEditMode(0, makePromptStep({ enabled: false }));
    store().setStepEnabled(true);
    store().deselect();

    store().enterEditMode(0, makePromptStep({ enabled: false }));

    expect(store().stepEnabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Script step execution mode override
// ---------------------------------------------------------------------------

describe("script step executionMode", () => {
  it("defaults to undefined (inherit) for a new script step", () => {
    store().setStepType(STEP_TYPES.SCRIPT);
    expect(store().scriptExecutionMode).toBeUndefined();
  });

  it("setScriptExecutionMode updates the value and marks dirty", () => {
    store().setScriptExecutionMode("interactive");
    expect(store().scriptExecutionMode).toBe("interactive");
    expect(store().isDirty).toBe(true);
  });

  it("enterEditMode loads executionMode from an existing script step", () => {
    store().enterEditMode(0, makeScriptStep({ executionMode: "headless" }));
    expect(store().scriptExecutionMode).toBe("headless");
  });

  it("enterEditMode leaves executionMode undefined when the step has no override", () => {
    store().enterEditMode(0, makeScriptStep());
    expect(store().scriptExecutionMode).toBeUndefined();
  });

  it("preserves an unsaved executionMode change in pending edits across deselect", () => {
    store().enterEditMode(0, makeScriptStep({ executionMode: "headless" }));
    store().setScriptExecutionMode("interactive");
    store().deselect();

    store().enterEditMode(0, makeScriptStep({ executionMode: "headless" }));

    expect(store().scriptExecutionMode).toBe("interactive");
  });

  it("cancelEdit discards an unsaved executionMode change", () => {
    store().enterEditMode(0, makeScriptStep({ executionMode: "headless" }));
    store().setScriptExecutionMode("interactive");
    store().cancelEdit();

    store().enterEditMode(0, makeScriptStep({ executionMode: "headless" }));

    expect(store().scriptExecutionMode).toBe("headless");
  });

  it("resetEditor clears executionMode back to undefined", () => {
    store().setScriptExecutionMode("interactive");
    store().resetEditor();
    expect(store().scriptExecutionMode).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Script step secrets, errorBehavior, and env round-trip
// ---------------------------------------------------------------------------

describe("script step secrets/errorBehavior/env round-trip", () => {
  it("enterEditMode loads secrets from an existing script step", () => {
    store().enterEditMode(
      0,
      makeScriptStep({ secrets: ["API_KEY", "DB_PASSWORD"] })
    );
    expect(store().properties.secrets).toEqual(["API_KEY", "DB_PASSWORD"]);
  });

  it("enterEditMode loads errorBehavior from an existing script step", () => {
    store().enterEditMode(
      0,
      makeScriptStep({ errorBehavior: { onError: "continue" } })
    );
    expect(store().properties.errorBehavior).toEqual({ onError: "continue" });
  });

  it("enterEditMode loads env from an existing script step", () => {
    store().enterEditMode(0, makeScriptStep({ env: { FOO: "bar" } }));
    expect(store().scriptEnv).toEqual({ FOO: "bar" });
  });

  it("enterEditMode leaves secrets/errorBehavior undefined when the step has none", () => {
    store().enterEditMode(0, makeScriptStep());
    expect(store().properties.secrets).toBeUndefined();
    expect(store().properties.errorBehavior).toBeUndefined();
  });

  it("preserves an unsaved secrets change in pending edits across deselect", () => {
    store().enterEditMode(0, makeScriptStep({ secrets: ["API_KEY"] }));
    store().setProperty("secrets", ["OTHER_KEY"]);
    store().deselect();

    store().enterEditMode(0, makeScriptStep({ secrets: ["API_KEY"] }));

    expect(store().properties.secrets).toEqual(["OTHER_KEY"]);
  });
});

// ---------------------------------------------------------------------------
// getPromptProperties
// ---------------------------------------------------------------------------

describe("getPromptProperties", () => {
  it("includes prompt text", () => {
    store().setPromptText("Do a thing");
    expect(store().getPromptProperties().prompt).toBe("Do a thing");
  });

  it("includes name when set", () => {
    store().setPromptText("Do a thing");
    store().setPromptName("My Step");
    expect(store().getPromptProperties().name).toBe("My Step");
  });

  it("omits undefined properties (inherits from workflow)", () => {
    store().setPromptText("Do a thing");
    const props = store().getPromptProperties();
    expect("harness" in props).toBe(false);
    expect("model" in props).toBe(false);
  });

  it("includes explicit harness and model overrides", () => {
    store().setPromptText("Do a thing");
    store().setProperty("harness", "claude-cli");
    store().setProperty("model", "claude-opus-4");
    const props = store().getPromptProperties();
    expect(props.harness).toBe("claude-cli");
    expect(props.model).toBe("claude-opus-4");
  });

  it("includes enabled=false only when the step is disabled", () => {
    store().setPromptText("Do a thing");
    expect("enabled" in store().getPromptProperties()).toBe(false);

    store().setStepEnabled(false);

    expect(store().getPromptProperties().enabled).toBe(false);
  });

  it("includes endCondition when script is non-empty", () => {
    store().setPromptText("Run tests");
    store().setEndCondition({ script: "npm test" });
    expect(store().getPromptProperties().endCondition?.script).toBe("npm test");
  });

  it("omits endCondition when script is empty/blank", () => {
    store().setPromptText("Run tests");
    store().setEndCondition({ script: "  " });
    expect("endCondition" in store().getPromptProperties()).toBe(false);
  });

  it("includes explicit errorBehavior overrides", () => {
    store().setPromptText("Retry on harness failure");
    store().setProperty("errorBehavior", {
      onError: "continue",
    });

    expect(store().getPromptProperties().errorBehavior).toEqual({
      onError: "continue",
    });
  });

  it("normalizes null errorBehavior overrides to stop", () => {
    store().setPromptText("Stop on harness failure");
    store().setProperty("errorBehavior", null);

    expect(store().properties.errorBehavior).toEqual({
      onError: "stopWorkflow",
    });
    expect(store().getPromptProperties().errorBehavior).toEqual({
      onError: "stopWorkflow",
    });
  });
});

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

describe("new-step draft dirty tracking", () => {
  /** Leave the draft for a queued step and come back to it. */
  function roundTripDraft(): void {
    store().enterEditMode(0, makePromptStep({ prompt: "Existing prompt" }));
    store().cancelEdit();
  }

  it("counts an inline worktree on an otherwise empty draft as dirty", () => {
    store().setStepType(STEP_TYPES.WORKFLOW);
    store().setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
    store().setSubWorkflowWorktree({ mode: "managed" });

    roundTripDraft();

    expect(store().subWorkflowInline?.worktree).toEqual({ mode: "managed" });
    expect(store().isDirty).toBe(true);
  });

  it("counts a changed inline kind on an otherwise empty draft as dirty", () => {
    store().setStepType(STEP_TYPES.WORKFLOW);
    store().setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
    store().setSubWorkflowInlineKind(STEP_TYPES.SCRIPT);

    roundTripDraft();

    expect(store().isDirty).toBe(true);
  });

  it("leaves a fresh inline form with nothing in it clean", () => {
    store().setStepType(STEP_TYPES.WORKFLOW);
    store().setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);

    roundTripDraft();

    expect(store().subWorkflowInline).not.toBeNull();
    expect(store().isDirty).toBe(false);
  });
});

describe("resetEditor", () => {
  it("clears all editor state back to defaults", () => {
    store().setPromptText("Some text");
    store().setProperty("harness", "claude-cli");
    store().setValidationError("field", "error");
    store().enterEditMode(0, makePromptStep());

    store().resetEditor();

    expect(store().promptText).toBe("");
    expect(store().isDirty).toBe(false);
    expect(store().validationErrors).toEqual({});
    expect(store().isNewPromptMode()).toBe(true);
    expect(store().selectedPromptIndex).toBeNull();
    expect(store().properties).toEqual(PROPERTY_DEFAULTS);
  });
});

describe("resetToDefaults", () => {
  it("clears content and properties without changing selection mode", () => {
    store().enterEditMode(0, makePromptStep({ prompt: "original" }));
    store().setPromptText("edited");
    store().resetToDefaults();

    expect(store().promptText).toBe("");
    expect(store().isDirty).toBe(false);
    expect(store().properties).toEqual(PROPERTY_DEFAULTS);
  });
});

describe("multi-selection draft preservation", () => {
  it("saves the active draft on entry and restores it when the selection collapses", () => {
    const steps = [
      makePromptStep({ prompt: "First" }),
      makePromptStep({ prompt: "Second" }),
      makePromptStep({ prompt: "Third" }),
    ];
    useWorkflowStore.getState().setPrompts(steps);
    store().selectPrompt(1, steps[1]);
    store().setPromptText("unsaved second step draft");

    store().extendMultiSelectionByRange(2);

    expect(store().multiSelection).toEqual({ indices: [1, 2], anchorIndex: 1 });
    expect(store().pendingEdits["queue:1"].promptText).toBe(
      "unsaved second step draft"
    );
    expect(store().selectionTarget.kind).toBe("newPrompt");

    store().toggleMultiSelection(2);

    expect(store().multiSelection).toBeNull();
    expect(store().selectionTarget).toEqual({ kind: "queue", index: 1 });
    expect(store().promptText).toBe("unsaved second step draft");
  });
});

describe("bulk edit patch", () => {
  const steps = [
    makePromptStep({ prompt: "one", color: "#111111", enabled: true }),
    makePromptStep({ prompt: "two", color: "#222222", enabled: false }),
    makePromptStep({ prompt: "three", color: "#111111", enabled: true }),
  ];

  beforeEach(() => {
    useWorkflowStore.getState().setPrompts(steps);
    useEditorStore.setState({
      multiSelection: { indices: [0, 1], anchorIndex: 0 },
      bulkPatch: {},
      isDirty: false,
    });
  });

  it("redirects field writes to the sparse patch and derives mixed values", () => {
    store().setProperty("color", "#abcdef");
    expect(store().properties.color).toBeUndefined();
    expect(store().bulkPatch.color).toBe("#abcdef");
    expect(getBulkDisplayValue(store(), steps, "color")).toBe("#abcdef");
    expect(getBulkDisplayValue(store(), steps, "enabled")).toBe(MIXED_VALUE);
  });

  it("normalizes a change back to the common original and clears dirty state", () => {
    useEditorStore.setState({
      multiSelection: { indices: [0, 2], anchorIndex: 0 },
    });
    store().setProperty("color", "#abcdef");
    expect(store().isDirty).toBe(true);
    store().setProperty("color", "#111111");
    expect(store().bulkPatch).toEqual({});
    expect(store().isDirty).toBe(false);
  });

  it("drops a mixed field and only reverts cascade-written companions", () => {
    useEditorStore.setState({
      multiSelection: { indices: [0, 1], anchorIndex: 0 },
      bulkPatch: {
        harness: "claude-cli",
        model: "claude-sonnet",
        additionalArgs: "--fast",
      },
      bulkCascadeCompanions: ["model", "additionalArgs"],
    });
    store().clearBulkPatchField("harness");
    store().clearBulkCascadeCompanions();
    expect(store().bulkPatch).toEqual({});

    store().setHarnessCascade({
      harness: "codex-cli",
      model: "gpt-5",
      additionalArgs: "--fast",
    });
    store().setHarnessCascade({
      harness: "claude-cli",
      model: "claude-opus-4",
      additionalArgs: null,
    });
    expect(store().bulkPatch).toEqual({});

    store().setHarnessCascade({
      harness: "codex-cli",
      model: "gpt-5",
      additionalArgs: "--fast",
    });
    store().setProperty("model", "separately-chosen");
    store().setHarnessCascade({
      harness: "claude-cli",
      model: "claude-opus-4",
      additionalArgs: null,
    });
    expect(store().bulkPatch).toEqual({ model: "separately-chosen" });
  });

  it("keeps the patch when the selection changes and discards it when cleared", () => {
    store().setProperty("color", "#abcdef");
    store().extendMultiSelectionByRange(2);
    expect(store().multiSelection?.indices).toEqual([0, 1, 2]);
    expect(store().bulkPatch.color).toBe("#abcdef");
    store().clearMultiSelection();
    expect(store().bulkPatch).toEqual({});
    expect(store().isDirty).toBe(false);
  });

  it("redirects enabled changes into the patch", () => {
    store().setStepEnabled(false);
    expect(store().stepEnabled).toBe(true);
    expect(store().bulkPatch.enabled).toBe(false);
    expect(store().isDirty).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Workflow (sub-workflow step) mode
// ---------------------------------------------------------------------------

describe("Workflow mode", () => {
  beforeEach(() => {
    store().resetEditor();
    useUiStore.setState({ promptPropertiesDrawerOpen: false });
  });

  it("keeps a multi-step inline workflow when editing its wrapper", () => {
    const workflow = {
      steps: [{ parallel: [{ prompt: "one" }, { prompt: "two" }] }],
      finalStep: { prompt: "finish" },
    };
    store().enterEditMode(0, { type: STEP_TYPES.WORKFLOW, workflow });
    expect(store().hasContent()).toBe(true);
    expect(store().validateRequired()).toBe(true);
    expect(store().subWorkflowInline?.multiStep).toEqual(workflow);
  });

  it("setStepType(WORKFLOW) stores the kind and closes the properties drawer", () => {
    useUiStore.setState({ promptPropertiesDrawerOpen: true });
    store().setPromptText("kept for the way back");

    store().setStepType(STEP_TYPES.WORKFLOW);

    expect(store().stepType).toBe(STEP_TYPES.WORKFLOW);
    expect(useUiStore.getState().promptPropertiesDrawerOpen).toBe(false);
    store().setStepType(STEP_TYPES.PROMPT);
    expect(store().promptText).toBe("kept for the way back");
  });

  it("loads a file workflow step's path, onFail and shared fields", () => {
    store().enterEditMode(1, {
      type: STEP_TYPES.WORKFLOW,
      workflow: "workflows/verify.ctrlyoke.yaml",
      onFail: "continue",
      name: "Verify",
      color: "#6b8e23",
      enabled: false,
    });

    expect(store()).toMatchObject({
      stepType: STEP_TYPES.WORKFLOW,
      subWorkflowPath: "workflows/verify.ctrlyoke.yaml",
      subWorkflowOnFail: "continue",
      subWorkflowInline: null,
      promptName: "Verify",
      stepEnabled: false,
      promptText: "",
      scriptCommand: "",
    });
    expect(store().properties.color).toBe("#6b8e23");
    expect(store().hasContent()).toBe(true);
  });

  it("defaults a loaded workflow step's onFail to stopWorkflow", () => {
    store().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: "workflows/verify.ctrlyoke.yaml",
    });
    expect(store().subWorkflowOnFail).toBe("stopWorkflow");
  });

  it("loads an inline prompt step into the prompt fields", () => {
    store().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      name: "Lane",
      color: "#123456",
      onFail: "continue",
      workflow: {
        prompt: "Implement the lane",
        model: "sonnet",
        color: "#abcdef",
        worktree: { mode: "managed", merge: true },
      },
    });

    expect(store()).toMatchObject({
      stepType: STEP_TYPES.WORKFLOW,
      subWorkflowInline: {
        kind: STEP_TYPES.PROMPT,
        worktree: { mode: "managed", merge: true },
        preserved: { color: "#abcdef" },
      },
      subWorkflowPath: "",
      subWorkflowOnFail: "continue",
      promptText: "Implement the lane",
      promptName: "Lane",
    });
    // The header's colour is the outer step's; the model is the wrapped one's.
    expect(store().properties.color).toBe("#123456");
    expect(store().properties.model).toBe("sonnet");
    expect(store().hasContent()).toBe(true);
    expect(store().validateRequired()).toBe(true);
  });

  it("loads an inline script step into the script fields", () => {
    store().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: { type: STEP_TYPES.SCRIPT, script: "npm test", timeoutSec: 30 },
    });

    expect(store().subWorkflowInline?.kind).toBe(STEP_TYPES.SCRIPT);
    expect(store().scriptCommand).toBe("npm test");
    expect(store().scriptTimeoutSec).toBe(30);
    expect(store().subWorkflowInline?.worktree).toBeUndefined();
  });

  it("validates an inline step as the step it wraps", () => {
    store().setStepType(STEP_TYPES.WORKFLOW);
    store().setSubWorkflowForm("inline");
    expect(store().validateRequired()).toBe(false);
    expect(store().validationErrors.promptText).toBe("Prompt text is required");

    store().setSubWorkflowInlineKind(STEP_TYPES.SCRIPT);
    expect(store().validateRequired()).toBe(false);
    expect(store().validationErrors.scriptCommand).toBe(
      "Script command is required"
    );

    store().setScriptCommand("npm test");
    store().setSubWorkflowWorktree({ mode: "named", branch: "" });
    expect(store().validateRequired()).toBe(false);
    expect(store().validationErrors.subWorkflowWorktree).toBe(
      "Branch is required for named worktree mode."
    );

    store().setSubWorkflowWorktree({ mode: "named", branch: "lane/docs" });
    expect(store().validateRequired()).toBe(true);
  });

  it("switches File and Inline without losing either form", () => {
    store().setStepType(STEP_TYPES.WORKFLOW);
    store().setSubWorkflowPath("workflows/verify.ctrlyoke.yaml");
    store().setSubWorkflowOnFail("continue");
    store().setSubWorkflowForm("inline");
    expect(store().subWorkflowInline).toEqual({
      kind: STEP_TYPES.PROMPT,
      worktree: undefined,
      preserved: {},
    });

    store().setSubWorkflowInlineKind(STEP_TYPES.SCRIPT);
    store().setScriptCommand("npm test");
    store().setSubWorkflowWorktree({ mode: "managed" });
    store().setSubWorkflowForm("file");

    expect(store().subWorkflowInline).toBeNull();
    expect(store().subWorkflowPath).toBe("workflows/verify.ctrlyoke.yaml");
    expect(store().subWorkflowOnFail).toBe("continue");
    expect(store().hasContent()).toBe(true);

    store().setSubWorkflowForm("inline");
    expect(store().subWorkflowInline).toMatchObject({
      kind: STEP_TYPES.SCRIPT,
      worktree: { mode: "managed" },
    });
    expect(store().scriptCommand).toBe("npm test");
  });

  it("drops a prompt's explicit type when the inline step becomes a script", () => {
    store().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: { type: STEP_TYPES.PROMPT, prompt: "p", name: "inner" },
    });
    expect(store().subWorkflowInline?.preserved).toEqual({
      type: STEP_TYPES.PROMPT,
      name: "inner",
    });
    store().setSubWorkflowInlineKind(STEP_TYPES.SCRIPT);
    expect(store().subWorkflowInline?.preserved).toEqual({ name: "inner" });
  });

  it("routes a prompt-editor insert into an inline prompt", () => {
    store().setStepType(STEP_TYPES.WORKFLOW);
    store().setSubWorkflowForm("inline");
    store().preparePromptEditorForInsert();
    expect(store().stepType).toBe(STEP_TYPES.WORKFLOW);
  });

  it("requires a non-empty workflow path", () => {
    store().setStepType(STEP_TYPES.WORKFLOW);
    store().setSubWorkflowPath("   ");
    expect(store().validateRequired()).toBe(false);
    expect(store().validationErrors.subWorkflowPath).toBe(
      "Workflow file is required"
    );

    store().setSubWorkflowPath("workflows/verify.ctrlyoke.yaml");
    expect(store().validationErrors.subWorkflowPath).toBeUndefined();
    expect(store().validateRequired()).toBe(true);
  });

  it("keeps an unsaved workflow edit across a step switch", () => {
    const step = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "workflows/verify.ctrlyoke.yaml",
    } as const;
    store().enterEditMode(0, step);
    store().setSubWorkflowPath("workflows/edited.ctrlyoke.yaml");
    store().enterEditMode(1, makePromptStep());
    expect(store().subWorkflowPath).toBe("");

    store().enterEditMode(0, step);
    expect(store().subWorkflowPath).toBe("workflows/edited.ctrlyoke.yaml");
    expect(store().isDirty).toBe(true);
  });

  it("resets the workflow fields with every other kind field", () => {
    store().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: { prompt: "Inline" },
      onFail: "continue",
    });
    store().resetEditor();

    expect(store()).toMatchObject({
      stepType: STEP_TYPES.PROMPT,
      subWorkflowPath: "",
      subWorkflowOnFail: "stopWorkflow",
      subWorkflowInline: null,
      subWorkflowSetAsideInline: null,
    });
  });

  it("switches a prompt-editor insert out of Workflow mode", () => {
    store().setStepType(STEP_TYPES.WORKFLOW);
    store().preparePromptEditorForInsert();
    expect(store().stepType).toBe(STEP_TYPES.PROMPT);
  });
});

describe("inline projection editor draft", () => {
  it.each([0, -1])("restores an edited wrapper at target %i", (index) => {
    store().enterEditMode(index, makePromptStep());
    store().setPromptName("Unfinished wrapper");
    const draft = captureInlineEditorDraft();
    store().resetEditor();
    restoreInlineEditorDraft(draft);
    expect(store().selectionTarget).toEqual(
      index < 0
        ? { kind: FINAL_STEP_PHASES.FINAL_STEP }
        : { kind: FINAL_STEP_PHASES.QUEUE, index }
    );
    expect(store().promptName).toBe("Unfinished wrapper");
    expect(store().isDirty).toBe(true);
  });

  it("restores a new-step draft", () => {
    store().setPromptName("New wrapper");
    const draft = captureInlineEditorDraft();
    store().resetEditor();
    restoreInlineEditorDraft(draft);
    expect(store().selectionTarget.kind).toBe("newPrompt");
    expect(store().promptName).toBe("New wrapper");
  });
});
