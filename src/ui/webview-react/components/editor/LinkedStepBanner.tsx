import React, { useCallback, useMemo, useState } from "react";
import { USER_FEEDBACK_SEVERITY } from "@root/types/DashboardConstants";
import {
  LINKED_STEP_EDIT_KINDS,
  type LinkedStepEditState,
} from "@root/types/LinkedStepEditing";
import { useSettingsStore } from "@store/settingsStore";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";
import {
  editLinkedPreset,
  relinkOpenStep,
  unlinkOpenStep,
} from "@utils/linkedStepEditor";
import { notifyUser } from "@utils/notifyUser";
import {
  StatusBanner,
  STATUS_BANNER_TONES,
  type StatusBannerAction,
} from "../shared/StatusBanner";
import { StepPresetParamsModal } from "../workflow/StepPresetParamsModal";

interface LinkedStepBannerProps {
  readonly state: LinkedStepEditState;
}

/**
 * The editor's banner for a step linked to a step preset (decisions 6 and 8):
 * "Linked to preset 'x' · Params · Edit preset · Unlink" while the step
 * follows its preset, "From preset 'x'" once it started, and **Relink** after
 * a rewind when the workflow still defines the preset.
 */
export const LinkedStepBanner: React.FC<LinkedStepBannerProps> = ({
  state,
}) => {
  const stepPresets = useSettingsStore((s) => s.workflowProperties.stepPresets);
  const preset = useMemo(
    () => getDeclaredPreset(stepPresets, state.preset),
    [stepPresets, state.preset]
  );
  const [paramsOpen, setParamsOpen] = useState(false);
  const declaredParams = preset?.params;
  const hasParams =
    declaredParams !== undefined && Object.keys(declaredParams).length > 0;

  const relink = useCallback(
    (params: Readonly<Record<string, string>> | undefined) => {
      const linked = relinkOpenStep(state, params, {
        keepDisplay: state.kind === LINKED_STEP_EDIT_KINDS.LINKED,
      });
      if (!linked) {
        notifyUser(
          `Step preset '${state.preset}' can't be linked with these params.`,
          USER_FEEDBACK_SEVERITY.WARNING
        );
      }
    },
    [state]
  );

  const actions: StatusBannerAction[] = [];
  if (state.kind === LINKED_STEP_EDIT_KINDS.LINKED) {
    if (hasParams) {
      actions.push({
        label: "Params",
        title: "Change the values this step gives the preset's params",
        onClick: () => setParamsOpen(true),
      });
    }
    if (preset) {
      actions.push({
        label: "Edit preset",
        "aria-label": `Edit preset ${state.preset}`,
        onClick: () => {
          editLinkedPreset(state.preset);
        },
      });
    }
    actions.push({
      label: "Unlink",
      title: "Turn this step into an ordinary step with the same content",
      onClick: unlinkOpenStep,
    });
  } else if (state.pending && preset) {
    actions.push({
      label: "Relink",
      title: "Follow the preset again",
      onClick: () => relink(state.params),
    });
  }

  const message =
    state.kind === LINKED_STEP_EDIT_KINDS.LINKED
      ? `Linked to preset '${state.preset}'`
      : `From preset '${state.preset}'`;

  return (
    <>
      <StatusBanner
        tone={STATUS_BANNER_TONES.INFO}
        icon="link"
        aria-label={message}
        actions={actions}
      >
        {message}
      </StatusBanner>
      {paramsOpen && declaredParams && (
        <StepPresetParamsModal
          presetName={state.preset}
          params={declaredParams}
          initialValues={state.params}
          title={`Params for "${state.preset}"`}
          submitLabel="Apply"
          onClose={() => setParamsOpen(false)}
          onSubmit={(values) => {
            setParamsOpen(false);
            relink(values);
          }}
        />
      )}
    </>
  );
};
