import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FinalStepFooter } from "@components/steps/FinalStepFooter";
import { LinkedStepBanner } from "@components/editor/LinkedStepBanner";
import {
  StepDefinitionUses,
  conditionPresetsUsedBy,
  variablesUsedBy,
  worktreePresetUsedBy,
} from "@components/editor/StepDefinitionUses";
import { useEditedLinkedStep } from "@hooks/useEditedLinkedStep";
import { useFinalStepContextMenu } from "@hooks/useFinalStepContextMenu";
import { useLinkedPreset } from "@hooks/useLinkedPreset";
import { LinkedPresetChip } from "@components/steps/LinkedPresetChip";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import {
  EDITOR_TARGET_KINDS,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import { getLinkedStepEditState } from "@root/types/LinkedStepEditing";
import { expandStepPresetReferences } from "@root/types/StepPresetLinks";
import { linkedExecuteUpdate } from "@utils/linkedStepEditor";

type Json = Record<string, any>;

const rich: StepPreset = {
  step: {
    name: "Fix and commit",
    prompt: "Fix the typecheck errors, then commit.",
    harness: "claude-cli",
    model: "sonnet",
    endCondition: { use: "committed" },
  } as StepPreset["step"],
};
const conditions = {
  committed: { script: "git status --porcelain", usedAs: "end" },
} as unknown as Json;

function expand(presets: Json, step: Json, extra: Json = {}): Json {
  return expandStepPresetReferences({
    stepPresets: presets,
    conditions,
    steps: [step],
    ...extra,
  }).steps[0] as Json;
}

const postMessage = getVsCodeApi().postMessage as ReturnType<typeof vi.fn>;

function sent(type: string): Json[] {
  return postMessage.mock.calls
    .map(([message]) => message as Json)
    .filter((message) => message.type === type);
}

function seedPresets(presets: Json): void {
  useSettingsStore.getState().updateWorkflowProperty("stepPresets", presets);
  useSettingsStore.getState().updateWorkflowProperty("conditions", conditions);
}

function openQueueStep(step: Json): void {
  useWorkflowStore
    .getState()
    .loadWorkflow({ fileName: "t.prompt.md", steps: [step as never] });
  useEditorStore
    .getState()
    .selectPrompt(
      { kind: "queue", index: 0 },
      useWorkflowStore.getState().steps[0]
    );
}

/** A lane wrapper whose inline root is the expansion of a reference. */
function linkedLane(presets: Json, reference: Json): Json {
  const wrapper = {
    type: "workflow",
    workflow: reference,
  };
  return expandStepPresetReferences({
    stepPresets: presets,
    conditions,
    steps: [wrapper],
  }).steps[0] as Json;
}

const Chip: React.FC<{ step: unknown }> = ({ step }) => {
  const link = useLinkedPreset(step);
  return link ? <LinkedPresetChip link={link} /> : <span>none</span>;
};

describe("linked step gaps", () => {
  beforeEach(() => {
    postMessage.mockClear();
    useWorkflowStore.getState().resetWorkflow();
    useEditorStore.getState().resetEditor();
    useSettingsStore.getState().resetSettings();
    useUiStore.getState().resetUi();
  });
  afterEach(cleanup);

  describe("final step", () => {
    const finalProps = (finalStep: Json) => ({
      finalStep: finalStep as WorkflowStep,
      status: null,
      loopCount: 0,
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      isExpanded: false,
      isSelected: false,
      isReadOnly: false,
      isDisabled: false,
      onSelect: vi.fn(),
      onSelectPass: vi.fn(),
      onToggleExpanded: vi.fn(),
      onToggleEnabled: vi.fn(),
    });

    it("shows the link chip on a linked final step and edits the preset from it", () => {
      seedPresets({ rich });
      const finalStep = expandStepPresetReferences({
        stepPresets: { rich },
        conditions,
        finalStep: { preset: "rich" },
      }).finalStep as Json;
      const props = finalProps(finalStep);
      render(<FinalStepFooter {...props} />);
      fireEvent.click(screen.getByTestId("linked-preset-chip"));
      expect(props.onSelect).not.toHaveBeenCalled();
      expect(useEditorStore.getState().selectionTarget).toMatchObject({
        kind: EDITOR_TARGET_KINDS.PRESET,
        name: "rich",
      });
    });

    it("shows no chip on an ordinary final step", () => {
      render(<FinalStepFooter {...finalProps({ prompt: "Done" })} />);
      expect(screen.queryByTestId("linked-preset-chip")).toBeNull();
    });

    const MenuHarness: React.FC<{ finalStep: Json }> = ({ finalStep }) => {
      const { openFinalStepContextMenu, finalStepContextMenuPortal } =
        useFinalStepContextMenu({
          finalStep: finalStep as WorkflowStep,
          isReadOnly: false,
          isDisabled: false,
          onToggleEnabled: vi.fn(),
        });
      return (
        <>
          <button onClick={() => openFinalStepContextMenu(1, 1)}>Open</button>
          {finalStepContextMenuPortal}
        </>
      );
    };

    it("offers Edit Preset… in the menu of a linked final step", () => {
      seedPresets({ rich });
      const finalStep = expandStepPresetReferences({
        stepPresets: { rich },
        conditions,
        finalStep: { preset: "rich" },
      }).finalStep as Json;
      render(<MenuHarness finalStep={finalStep} />);
      fireEvent.click(screen.getByRole("button", { name: "Open" }));
      fireEvent.click(screen.getByRole("menuitem", { name: /Edit Preset…/ }));
      expect(useEditorStore.getState().selectionTarget).toMatchObject({
        kind: EDITOR_TARGET_KINDS.PRESET,
        name: "rich",
      });
    });

    it("offers no Edit Preset… for an ordinary final step", () => {
      render(<MenuHarness finalStep={{ prompt: "Done" }} />);
      fireEvent.click(screen.getByRole("button", { name: "Open" }));
      expect(
        screen.queryByRole("menuitem", { name: /Edit Preset…/ })
      ).toBeNull();
    });

    it("opens a linked final step in the editor locked, with the banner state", () => {
      seedPresets({ rich });
      const finalStep = expandStepPresetReferences({
        stepPresets: { rich },
        conditions,
        finalStep: { preset: "rich" },
      }).finalStep as Json;
      useWorkflowStore.getState().loadWorkflow({
        fileName: "t.prompt.md",
        steps: [{ prompt: "a" }],
        finalStep: finalStep as never,
      });
      useEditorStore
        .getState()
        .selectPrompt(
          { kind: FINAL_STEP_PHASES.FINAL_STEP },
          useWorkflowStore.getState().finalStep as never
        );
      const Probe: React.FC = () => {
        const edited = useEditedLinkedStep();
        return (
          <span data-testid="p">
            {edited ? `${edited.state.kind}:${edited.contentLocked}` : "none"}
          </span>
        );
      };
      render(<Probe />);
      expect(screen.getByTestId("p")).toHaveTextContent("linked:true");
    });
  });

  describe("linked lane root", () => {
    const lane = (): Json =>
      linkedLane({ rich }, { preset: "rich", worktree: { use: "isolated" } });

    it("expands with the marker on the root, not the wrapper", () => {
      const step = lane();
      expect(step.presetLink).toBeUndefined();
      expect(step.workflow.presetLink.preset).toBe("rich");
    });

    it("shows the chip, and edits the preset from it", () => {
      seedPresets({ rich });
      render(<Chip step={lane()} />);
      fireEvent.click(screen.getByTestId("linked-preset-chip"));
      expect(useEditorStore.getState().selectionTarget).toMatchObject({
        kind: EDITOR_TARGET_KINDS.PRESET,
        name: "rich",
      });
    });

    it("shows an unresolved lane root in the warning style with nothing to edit", () => {
      seedPresets({});
      const step = linkedLane({}, { preset: "missing" });
      expect(step.workflow.presetLink.unresolved).toBeTruthy();
      render(<Chip step={step} />);
      const chip = screen.getByTestId("linked-preset-chip");
      expect(chip.tagName).toBe("SPAN");
      expect(chip.className).toContain("warning");
    });

    it("gives the editor the banner state and locks the content", () => {
      seedPresets({ rich });
      const step = lane();
      expect(getLinkedStepEditState(step)).toMatchObject({
        kind: "linked",
        preset: "rich",
      });
      openQueueStep(step);
      const Probe: React.FC = () => {
        const edited = useEditedLinkedStep();
        return (
          <span data-testid="p">
            {edited ? `${edited.state.kind}:${edited.contentLocked}` : "none"}
          </span>
        );
      };
      render(<Probe />);
      expect(screen.getByTestId("p")).toHaveTextContent("linked:true");
    });

    it("offers no Relink for a started lane", () => {
      const started = {
        ...lane(),
        workflow: { prompt: "x" },
        _runtime: {
          stepId: "s1",
          startedAt: 1,
          presetLink: { preset: "rich" },
        },
      };
      expect(getLinkedStepEditState(started)).toMatchObject({
        kind: "frozen",
        pending: false,
      });
    });

    it("Unlink sends the root without its marker", () => {
      seedPresets({ rich });
      openQueueStep(lane());
      render(<LinkedStepBanner state={getLinkedStepEditState(lane())!} />);
      fireEvent.click(screen.getByRole("button", { name: "Unlink" }));
      const updates = sent(MESSAGE_TYPES.UPDATE_PROMPT);
      expect(updates).toHaveLength(1);
      expect(updates[0].properties.workflow.presetLink).toBeUndefined();
      expect(updates[0].properties.workflow.prompt).toBe(
        "Fix the typecheck errors, then commit."
      );
    });

    it("sends the lane unchanged, marker inside, on Send/Queue", () => {
      seedPresets({ rich });
      openQueueStep(lane());
      const update = linkedExecuteUpdate();
      expect((update?.properties as Json).workflow.presetLink.preset).toBe(
        "rich"
      );
    });

    it("lists the lane root's condition presets under 'This step uses'", () => {
      seedPresets({ rich });
      expect(conditionPresetsUsedBy(lane())).toEqual(["committed"]);
      render(
        <StepDefinitionUses
          step={lane()}
          linkedPresetName="rich"
          isMobile={false}
        />
      );
      expect(
        screen.getByText("Condition preset: committed")
      ).toBeInTheDocument();
    });
  });

  describe("This step uses", () => {
    it("counts pre and end conditions and a script step's use once each", () => {
      expect(
        conditionPresetsUsedBy({
          prompt: "x",
          preCondition: { use: "a" },
          endCondition: { use: "b" },
        }).sort()
      ).toEqual(["a", "b"]);
      expect(conditionPresetsUsedBy({ type: "script", use: "check" })).toEqual([
        "check",
      ]);
      expect(conditionPresetsUsedBy({ prompt: "plain" })).toEqual([]);
    });

    it("reads an inline child's worktree reference and a step's variables", () => {
      expect(
        worktreePresetUsedBy({
          type: "workflow",
          workflow: { prompt: "x", worktree: { use: "isolated" } },
        })
      ).toBe("isolated");
      expect(worktreePresetUsedBy({ prompt: "x" })).toBeUndefined();
      expect(variablesUsedBy({ prompt: "Ship {{a}} and {{b}}" })).toEqual([
        "a",
        "b",
      ]);
    });
  });

  describe("Relink", () => {
    it("clears fields the preset no longer sets and keeps own display overrides", () => {
      const slimmer: StepPreset = {
        step: {
          name: "Fix and commit",
          prompt: "Fix the typecheck errors, then commit.",
          harness: "claude-cli",
          endCondition: { use: "committed" },
        } as StepPreset["step"],
      };
      seedPresets({ rich: slimmer });
      // A rewound step: it ran the old expansion (with a model), has its own
      // color, and kept the preset's old name (not an override).
      const frozen: Json = {
        ...(expand({ rich }, { preset: "rich" }) as Json),
        color: "blue",
        _runtime: { stepId: "s1", presetLink: { preset: "rich" } },
      };
      delete frozen.presetLink;
      openQueueStep(frozen);
      render(<LinkedStepBanner state={getLinkedStepEditState(frozen)!} />);
      fireEvent.click(screen.getByRole("button", { name: "Relink" }));
      const [update] = sent(MESSAGE_TYPES.UPDATE_PROMPT);
      expect(update.clearProperties).toContain("model");
      expect(update.properties.presetLink.preset).toBe("rich");
      expect(update.properties.model).toBeUndefined();
      expect(update.properties.color).toBe("blue");
      // The preset's own name is not carried as an override.
      expect(update.promptName).toBe("Fix and commit");
    });

    it("drops a name that only echoed the old params when params change", () => {
      const changelog: StepPreset = {
        params: { area: { description: "What changed" } },
        step: { name: "Changelog ({area})", prompt: "Entry for {area}." },
      };
      seedPresets({ changelog });
      openQueueStep(
        expand(
          { changelog },
          { preset: "changelog", params: { area: "parser" } }
        )
      );
      const state = getLinkedStepEditState(
        useWorkflowStore.getState().steps[0]
      )!;
      render(<LinkedStepBanner state={state} />);
      fireEvent.click(screen.getByRole("button", { name: "Params" }));
      fireEvent.change(screen.getByLabelText(/area/), {
        target: { value: "CLI" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Apply" }));
      const [update] = sent(MESSAGE_TYPES.UPDATE_PROMPT);
      expect(update.promptName).toBe("Changelog (CLI)");
    });
  });

  describe("keep-link payloads for a preset with harness, model and end condition", () => {
    it("Send and Queue post the content, and the claim, of an unchanged step", () => {
      seedPresets({ rich });
      openQueueStep(expand({ rich }, { preset: "rich" }));
      const update = linkedExecuteUpdate()!;
      expect(update.text).toBe("Fix the typecheck errors, then commit.");
      expect(update.properties).toMatchObject({
        harness: "claude-cli",
        model: "sonnet",
        endCondition: { use: "committed" },
        presetLink: { preset: "rich" },
      });
    });
  });
});
