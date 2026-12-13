import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAddStepPreset } from "@hooks/useAddStepPreset";
import { useEditorStore } from "@store/editorStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { useSettingsStore } from "@store/settingsStore";
import { FINAL_STEP_PHASES, MESSAGE_TYPES, STEP_TYPES } from "@/types/messages";
import {
  INSERT_STEP_SOURCES,
  USER_FEEDBACK_SEVERITY,
} from "@root/types/DashboardConstants";
import {
  STEP_PRESET_SOURCES,
  type StepPresetEntry,
} from "@root/types/StepPresetMaterializer";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import { chooseCustomSelectOption } from "../fixtures/customSelect";

const notifyUser = vi.hoisted(() => vi.fn());
vi.mock("@utils/notifyUser", () => ({ notifyUser }));

const postMessage = vi.fn();
let hook: ReturnType<typeof useAddStepPreset>;

function Probe() {
  hook = useAddStepPreset();
  return (
    <div>
      <textarea data-testid="field" />
      {hook.paramsModal}
    </div>
  );
}

const entry = (name: string, preset: StepPreset): StepPresetEntry => ({
  name,
  source: STEP_PRESET_SOURCES.USER,
  preset,
});

function insertCalls() {
  return postMessage.mock.calls
    .map((c) => c[0])
    .filter((m) => m.type === MESSAGE_TYPES.INSERT_WORKFLOW_STEP);
}

/** A sent step's content, without the link marker it travels with. */
function contentOf(step: Record<string, unknown>) {
  const { presetLink: _link, ...content } = step;
  return content;
}

describe("useAddStepPreset", () => {
  beforeEach(() => {
    postMessage.mockReset();
    notifyUser.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(() => null), setState: vi.fn() },
    });
    useWorkflowStore.getState().resetWorkflow();
    useEditorStore.getState().resetEditor();
    useUiStore.getState().resetUi();
    useSettingsStore.setState({ workflowProperties: {} });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "t.prompt.md",
      steps: [{ prompt: "one" }, { prompt: "two" }],
    });
  });
  afterEach(() => cleanup());

  it("inserts a library preset as a linked step with the preset in a stepPresets patch", () => {
    render(<Probe />);
    const preset = { step: { name: "Fix", prompt: "fix it" } };
    act(() => hook.addPreset(entry("fix", preset), 1));
    expect(insertCalls()).toEqual([
      {
        type: MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
        afterIndex: 1,
        step: {
          name: "Fix",
          prompt: "fix it",
          presetLink: {
            preset: "fix",
            fingerprint: expect.any(String),
            inherited: { name: "Fix" },
          },
        },
        source: INSERT_STEP_SOURCES.PRESET,
        stepPresets: { fix: preset },
      },
    ]);
  });

  it("sends no stepPresets patch for a preset the workflow already defines", () => {
    const preset = { step: { name: "Fix", prompt: "fix it" } };
    useSettingsStore.setState({
      workflowProperties: { stepPresets: { fix: preset } },
    });
    render(<Probe />);
    act(() =>
      hook.addPreset(
        { name: "fix", source: STEP_PRESET_SOURCES.WORKFLOW, preset },
        1
      )
    );
    const [message] = insertCalls();
    expect(message).not.toHaveProperty("stepPresets");
    expect(message.step.presetLink.preset).toBe("fix");
  });

  it("records the params on the link and substitutes them in the content", () => {
    render(<Probe />);
    act(() =>
      hook.addPreset(
        entry("m", {
          params: { branch: { default: "main" } },
          step: { prompt: "Merge {branch}" },
        }),
        0
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Add step" }));
    const [message] = insertCalls();
    expect(message.step.prompt).toBe("Merge main");
    expect(message.step.presetLink.params).toEqual({ branch: "main" });
  });

  it("keeps a script preset with literal env params as a copy", () => {
    render(<Probe />);
    act(() =>
      hook.addPreset(
        entry("run", {
          params: { target: { default: "dev" } },
          step: { type: STEP_TYPES.SCRIPT, script: "make" },
        }),
        0
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Add step" }));
    const [message] = insertCalls();
    expect(message.step).toEqual({
      type: STEP_TYPES.SCRIPT,
      script: "make",
      env: { target: "dev" },
    });
    expect(message).not.toHaveProperty("stepPresets");
  });

  it("inserts a script preset and a workflow preset as written", () => {
    render(<Probe />);
    act(() =>
      hook.addPreset(
        entry("lint", {
          step: { type: STEP_TYPES.SCRIPT, script: "npm run lint" },
        }),
        0
      )
    );
    act(() =>
      hook.addPreset(
        entry("child", {
          step: {
            type: STEP_TYPES.WORKFLOW,
            workflow: { steps: [{ prompt: "x" }] },
          },
        }),
        0
      )
    );
    expect(insertCalls().map((m) => contentOf(m.step))).toEqual([
      { type: STEP_TYPES.SCRIPT, script: "npm run lint" },
      { type: STEP_TYPES.WORKFLOW, workflow: { steps: [{ prompt: "x" }] } },
    ]);
  });

  it("sends the carried conditions as a patch in the same message", () => {
    render(<Probe />);
    const gate = { usedAs: "any" as const, script: "test -f x" };
    act(() =>
      hook.addPreset(
        entry("gated", {
          conditions: { gate },
          step: { prompt: "p", endCondition: { use: "gate" } },
        }),
        1
      )
    );
    const [message] = insertCalls();
    expect(message.conditions).toEqual({ gate });
    expect(contentOf(message.step)).toEqual({
      prompt: "p",
      endCondition: { use: "gate" },
    });
  });

  it("uses the target workflow's conditions: an identical one adds no patch", () => {
    const gate = { usedAs: "any" as const, script: "test -f x" };
    useSettingsStore.setState({ workflowProperties: { conditions: { gate } } });
    render(<Probe />);
    act(() =>
      hook.addPreset(
        entry("gated", {
          conditions: { gate },
          step: { prompt: "p", endCondition: { use: "gate" } },
        }),
        1
      )
    );
    expect(insertCalls()[0]).not.toHaveProperty("conditions");
  });

  it("bakes a different condition into the step instead of patching the workflow", () => {
    useSettingsStore.setState({
      workflowProperties: {
        conditions: { gate: { usedAs: "any", script: "other" } },
      },
    });
    render(<Probe />);
    act(() =>
      hook.addPreset(
        entry("gated", {
          conditions: { gate: { usedAs: "any", script: "test -f x" } },
          step: { prompt: "p", endCondition: { use: "gate" } },
        }),
        1
      )
    );
    const [message] = insertCalls();
    expect(message).not.toHaveProperty("conditions");
    expect(message.step.endCondition).not.toHaveProperty("use");
    expect(message.step.endCondition.script).toBe("test -f x");
  });

  it("selects the inserted step once echoed, without focusing it", () => {
    const { getByTestId } = render(<Probe />);
    const field = getByTestId("field");
    field.focus();
    act(() => hook.addPreset(entry("fix", { step: { prompt: "fix" } }), 0));
    expect(useEditorStore.getState().selectionTarget.kind).not.toBe(
      FINAL_STEP_PHASES.QUEUE
    );
    act(() => {
      useWorkflowStore.getState().loadWorkflow({
        fileName: "t.prompt.md",
        steps: [{ prompt: "one" }, { prompt: "fix" }, { prompt: "two" }],
      });
    });
    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 1,
    });
    expect(useEditorStore.getState().pendingPromptEditorFocus).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("inserts a condition-preset script reference", () => {
    render(<Probe />);
    act(() => hook.addConditionScript("gate", 1));
    expect(insertCalls()).toEqual([
      {
        type: MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
        afterIndex: 1,
        step: { type: STEP_TYPES.SCRIPT, use: "gate" },
        source: INSERT_STEP_SOURCES.PRESET,
      },
    ]);
  });

  it("copies a library condition preset in with its script reference", () => {
    render(<Probe />);
    const gate = { usedAs: "any" as const, script: "test -f done" };
    act(() => hook.addConditionScript("gate", 1, gate));
    expect(insertCalls()).toEqual([
      {
        type: MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
        afterIndex: 1,
        step: { type: STEP_TYPES.SCRIPT, use: "gate" },
        source: INSERT_STEP_SOURCES.PRESET,
        conditions: { gate },
      },
    ]);
  });

  it("shows a materialize error and inserts nothing", () => {
    render(<Probe />);
    // A workflow-type preset can't declare params, so submitting the form fails.
    act(() =>
      hook.addPreset(
        entry("typed", {
          params: { n: { default: "a" } },
          step: { type: STEP_TYPES.WORKFLOW, workflow: { steps: [] } },
        }),
        0
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Add step" }));
    expect(insertCalls()).toHaveLength(0);
    expect(notifyUser).toHaveBeenCalledWith(
      expect.stringContaining("cannot declare params"),
      USER_FEEDBACK_SEVERITY.ERROR
    );
  });

  describe("params form", () => {
    const mergeBranch = entry("merge-branch", {
      params: { branch: { description: "Branch to merge" } },
      step: { name: "Merge {branch}", prompt: "Merge {branch}" },
    });

    it("opens the Add form for a preset with params instead of inserting", () => {
      render(<Probe />);
      act(() => hook.addPreset(mergeBranch, 1));
      expect(insertCalls()).toHaveLength(0);
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(screen.getByText('Add "merge-branch"')).toBeTruthy();
      expect(screen.getByText("Branch to merge")).toBeTruthy();
    });

    it("disables submit while a required param is blank, then inserts the substituted step", () => {
      render(<Probe />);
      act(() => hook.addPreset(mergeBranch, 1));
      const submit = screen.getByRole("button", { name: "Add step" });
      expect((submit as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(screen.getByLabelText("branch"), {
        target: { value: "release" },
      });
      expect((submit as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(submit);
      expect(insertCalls()).toEqual([
        {
          type: MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
          afterIndex: 1,
          step: {
            name: "Merge release",
            prompt: "Merge release",
            presetLink: {
              preset: "merge-branch",
              params: { branch: "release" },
              fingerprint: expect.any(String),
              inherited: { name: "Merge release" },
            },
          },
          source: INSERT_STEP_SOURCES.PRESET,
          stepPresets: { "merge-branch": mergeBranch.preset },
        },
      ]);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("prefills a default, so submit is enabled at once", () => {
      render(<Probe />);
      act(() =>
        hook.addPreset(
          entry("m", {
            params: { branch: { default: "main" } },
            step: { prompt: "Merge {branch}" },
          }),
          0
        )
      );
      expect((screen.getByLabelText("branch") as HTMLInputElement).value).toBe(
        "main"
      );
      fireEvent.click(screen.getByRole("button", { name: "Add step" }));
      expect(contentOf(insertCalls()[0].step)).toEqual({
        prompt: "Merge main",
      });
    });

    it("renders a select param with its options", () => {
      render(<Probe />);
      act(() =>
        hook.addPreset(
          entry("s", {
            params: { kind: { type: "select", options: ["a", "b"] } },
            step: { prompt: "{kind}" },
          }),
          0
        )
      );
      const select = screen.getByRole("button", { name: /^kind/ });
      expect(select).toHaveTextContent("a");
      chooseCustomSelectOption(select, "b");
      fireEvent.click(screen.getByRole("button", { name: "Add step" }));
      expect(contentOf(insertCalls()[0].step)).toEqual({ prompt: "b" });
    });

    it("Cancel closes the form without inserting", () => {
      render(<Probe />);
      act(() => hook.addPreset(mergeBranch, 1));
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(insertCalls()).toHaveLength(0);
    });
  });
});
