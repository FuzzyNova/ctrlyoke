import { beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";

const sendMessage = vi.fn();
vi.mock("@messaging/sendMessage", () => ({
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));

import {
  deleteWorkflowStepPreset,
  replaceWorkflowStepPresets,
  saveWorkflowStepPreset,
} from "@utils/workflowStepPresetMutation";

describe("workflowStepPresetMutation", () => {
  beforeEach(() => sendMessage.mockClear());

  const preset = { step: { prompt: "Fix" } };

  it("sends a save with the guard only when one is given", () => {
    saveWorkflowStepPreset("fix", preset);
    saveWorkflowStepPreset("fix", preset, { expectExisting: false });
    expect(sendMessage).toHaveBeenNthCalledWith(
      1,
      MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
      { name: "fix", preset }
    );
    expect(sendMessage).toHaveBeenNthCalledWith(
      2,
      MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
      { name: "fix", preset, expectExisting: false }
    );
  });

  it("sends a delete as a null preset and passes a captured mutation through", () => {
    const mutation = {
      address: { workflowKey: "k", kind: "draft" },
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 1,
    } as never;
    deleteWorkflowStepPreset("fix", { expectExisting: true, mutation });
    expect(sendMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
      { name: "fix", preset: null, expectExisting: true, mutation }
    );
  });

  it("replaces the whole map in one message, and sends nothing when unchanged", () => {
    const other = { step: { prompt: "Other" } };
    replaceWorkflowStepPresets({ fix: preset }, { fix: preset });
    expect(sendMessage).not.toHaveBeenCalled();

    replaceWorkflowStepPresets({ fix: preset, other }, { other });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
      { presets: { other } }
    );

    sendMessage.mockClear();
    replaceWorkflowStepPresets({ fix: preset }, {});
    expect(sendMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
      { presets: {} }
    );
  });
});
