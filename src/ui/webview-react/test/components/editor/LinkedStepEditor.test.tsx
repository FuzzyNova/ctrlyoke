import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LinkedStepBanner } from "@components/editor/LinkedStepBanner";
import { StepDefinitionUses } from "@components/editor/StepDefinitionUses";
import { useEditedLinkedStep } from "@hooks/useEditedLinkedStep";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import {
  EDITOR_TARGET_KINDS,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import { getLinkedStepEditState } from "@root/types/LinkedStepEditing";
import { expandStepPresetReferences } from "@root/types/StepPresetLinks";

type Json = Record<string, any>;

const changelog: StepPreset = {
  params: { area: { description: "What changed" } },
  step: {
    name: "Changelog ({area})",
    prompt: "Add a CHANGELOG entry for the {area} change.",
  },
};

function linkedStep(area = "parser"): Json {
  return expandStepPresetReferences({
    stepPresets: { changelog },
    steps: [{ preset: "changelog", params: { area } }],
  }).steps[0] as Json;
}

const postMessage = getVsCodeApi().postMessage as ReturnType<typeof vi.fn>;

function openLinkedStep(step: Json = linkedStep()): void {
  useSettingsStore
    .getState()
    .updateWorkflowProperty("stepPresets", { changelog });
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

function sent(type: string): Json[] {
  return postMessage.mock.calls
    .map(([message]) => message as Json)
    .filter((message) => message.type === type);
}

const Probe: React.FC = () => {
  const edited = useEditedLinkedStep();
  return (
    <div
      data-testid="probe"
      data-locked={edited?.contentLocked ? "true" : "false"}
      data-kind={edited?.state.kind ?? "none"}
    />
  );
};

describe("linked step in the editor", () => {
  beforeEach(() => {
    postMessage.mockClear();
    useWorkflowStore.getState().resetWorkflow();
    useEditorStore.getState().resetEditor();
    useSettingsStore.getState().resetSettings();
    useUiStore.getState().resetUi();
  });

  describe("useEditedLinkedStep", () => {
    it("locks the content of a linked step", () => {
      openLinkedStep();
      render(<Probe />);
      expect(screen.getByTestId("probe")).toHaveAttribute(
        "data-locked",
        "true"
      );
      expect(screen.getByTestId("probe")).toHaveAttribute(
        "data-kind",
        "linked"
      );
    });

    it("leaves an ordinary step and a new prompt unlocked", () => {
      useWorkflowStore.getState().loadWorkflow({
        fileName: "t.prompt.md",
        steps: [{ prompt: "Plain" }],
      });
      useEditorStore
        .getState()
        .selectPrompt(
          { kind: "queue", index: 0 },
          useWorkflowStore.getState().steps[0]
        );
      const { rerender } = render(<Probe />);
      expect(screen.getByTestId("probe")).toHaveAttribute("data-kind", "none");
      act(() => useEditorStore.getState().cancelEdit());
      rerender(<Probe />);
      expect(screen.getByTestId("probe")).toHaveAttribute(
        "data-locked",
        "false"
      );
    });

    it("shows a started step as from its preset, not locked", () => {
      openLinkedStep({
        prompt: "Add a CHANGELOG entry for the parser change.",
        _runtime: {
          stepId: "s1",
          startedAt: 1,
          presetLink: { preset: "changelog", params: { area: "parser" } },
        },
      });
      render(<Probe />);
      expect(screen.getByTestId("probe")).toHaveAttribute(
        "data-kind",
        "frozen"
      );
      expect(screen.getByTestId("probe")).toHaveAttribute(
        "data-locked",
        "false"
      );
    });
  });

  describe("LinkedStepBanner", () => {
    it("offers Edit preset and Unlink on a linked step", () => {
      openLinkedStep();
      render(
        <LinkedStepBanner state={getLinkedStepEditState(linkedStep())!} />
      );
      expect(
        screen.getByText("Linked to preset 'changelog'")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /Edit preset/ })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Unlink" })
      ).toBeInTheDocument();
    });

    it("Edit preset opens the preset in the PRESET target", () => {
      openLinkedStep();
      render(
        <LinkedStepBanner state={getLinkedStepEditState(linkedStep())!} />
      );
      fireEvent.click(screen.getByRole("button", { name: /Edit preset/ }));
      expect(useEditorStore.getState().selectionTarget).toMatchObject({
        kind: EDITOR_TARGET_KINDS.PRESET,
        name: "changelog",
      });
    });

    it("Unlink sends one update that clears the marker and keeps the content", () => {
      openLinkedStep();
      render(
        <LinkedStepBanner state={getLinkedStepEditState(linkedStep())!} />
      );
      fireEvent.click(screen.getByRole("button", { name: "Unlink" }));
      const updates = sent(MESSAGE_TYPES.UPDATE_PROMPT);
      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({
        index: 0,
        text: "Add a CHANGELOG entry for the parser change.",
        clearProperties: ["presetLink"],
      });
    });

    it("changing params re-expands the step and keeps the link", () => {
      openLinkedStep();
      render(
        <LinkedStepBanner state={getLinkedStepEditState(linkedStep())!} />
      );
      fireEvent.click(screen.getByRole("button", { name: "Params" }));
      const input = screen.getByLabelText(/area/);
      fireEvent.change(input, { target: { value: "CLI" } });
      fireEvent.click(screen.getByRole("button", { name: "Apply" }));
      const updates = sent(MESSAGE_TYPES.UPDATE_PROMPT);
      expect(updates).toHaveLength(1);
      expect(updates[0].text).toBe("Add a CHANGELOG entry for the CLI change.");
      expect(updates[0].properties.presetLink).toMatchObject({
        preset: "changelog",
        params: { area: "CLI" },
      });
    });

    it("offers Relink on a rewound step only while the preset exists", () => {
      const rewound = {
        prompt: "Add a CHANGELOG entry for the parser change.",
        _runtime: {
          stepId: "s1",
          presetLink: { preset: "changelog", params: { area: "parser" } },
        },
      };
      openLinkedStep(rewound);
      const state = getLinkedStepEditState(rewound)!;
      const { unmount } = render(<LinkedStepBanner state={state} />);
      expect(screen.getByText("From preset 'changelog'")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Relink" }));
      const updates = sent(MESSAGE_TYPES.UPDATE_PROMPT);
      expect(updates).toHaveLength(1);
      expect(updates[0].properties.presetLink).toMatchObject({
        preset: "changelog",
        params: { area: "parser" },
      });
      unmount();

      act(() =>
        useSettingsStore.getState().updateWorkflowProperty("stepPresets", {})
      );
      render(<LinkedStepBanner state={state} />);
      expect(screen.queryByRole("button", { name: "Relink" })).toBeNull();
    });

    it("offers no Relink on a step that ran", () => {
      const ran = {
        prompt: "x",
        _runtime: {
          stepId: "s1",
          startedAt: 1,
          presetLink: { preset: "changelog" },
        },
      };
      openLinkedStep(ran);
      render(<LinkedStepBanner state={getLinkedStepEditState(ran)!} />);
      expect(screen.getByText("From preset 'changelog'")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Relink" })).toBeNull();
    });
  });

  describe("StepDefinitionUses (step drawer Definitions page)", () => {
    it("lists the step preset and the condition presets the step uses, each with Edit", () => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty("stepPresets", { changelog });
      render(
        <StepDefinitionUses
          step={{
            prompt: "x",
            endCondition: { use: "committed" },
          }}
          linkedPresetName="changelog"
          isMobile={false}
        />
      );
      expect(screen.getByText("Step preset: changelog")).toBeInTheDocument();
      expect(
        screen.getByText("Condition preset: committed")
      ).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", { name: "Edit condition preset committed" })
      );
      expect(useUiStore.getState().conditionPresetRevealRequest).toMatchObject({
        name: "committed",
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Edit step preset changelog" })
      );
      expect(useEditorStore.getState().selectionTarget.kind).toBe(
        EDITOR_TARGET_KINDS.PRESET
      );
    });
  });
});
