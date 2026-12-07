import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  MESSAGE_TYPES,
  SETTING_PATHS,
  STEP_PRESET_SAVE_TARGETS,
  STEP_PRESET_SAVE_TARGET_LABELS,
  type StepPresetSaveTarget,
} from "@root/types/DashboardConstants";
import type { StepPreset, WorkflowStep } from "@root/types/CtrlYokeTypes";
import { BUILT_IN_STEP_PRESETS } from "@root/types/BuiltInStepPresets";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useSaveStepPresetStore } from "@store/saveStepPresetStore";
import {
  selectOwnStepPresets,
  selectStepPresetScope,
  useSettingsStore,
} from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { saveWorkflowStepPreset } from "@utils/workflowStepPresetMutation";
import {
  buildStepPresetFromForm,
  hasRelativeWorkflowPath,
  paramCandidates,
  shadowWarning,
  suggestStepPresetName,
  validateStepPresetName,
  type StepPresetParamForm,
} from "@utils/saveStepPreset";
import { Button, Modal } from "../shared";

const INPUT_CLASS =
  "w-full min-w-0 px-2 py-1.5 rounded-sm bg-input-bg text-input-fg border border-input-border focus:outline-hidden focus:border-focus-border text-xs";

const NO_RELOAD_YET = Symbol("no-reload-yet");

interface SaveStepPresetFormProps {
  step: WorkflowStep;
  onClose: () => void;
}

const SaveStepPresetForm: React.FC<SaveStepPresetFormProps> = ({
  step,
  onClose,
}) => {
  const vscode = useVsCodeApi();
  const ownPresets = useSettingsStore(selectOwnStepPresets);
  const workspaceLibrary = useSettingsStore((s) =>
    selectStepPresetScope(s, "workspace")
  );
  const userLibrary = useSettingsStore((s) => selectStepPresetScope(s, "user"));
  const workflowConditions = useSettingsStore(
    (s) => s.workflowProperties.conditions
  );
  const fullGlobalSettings = useSettingsStore((s) => s.fullGlobalSettings);
  const globalSettingsReadOnly = useSettingsStore(
    (s) => s.globalSettingsReadOnly
  );
  const workflowReadOnly = useUiStore((s) =>
    s.loadedWorkflows.some(
      (workflow) =>
        workflow.id === s.activeWorkflowId && !!workflow.externalOwner
    )
  );

  // Library saves wait for a settings payload that arrives after the dialog
  // opened, so the replace confirmation sees the scope's current entries.
  const settingsAtOpen = useRef<unknown>(NO_RELOAD_YET);
  if (settingsAtOpen.current === NO_RELOAD_YET) {
    settingsAtOpen.current = fullGlobalSettings;
  }
  useEffect(() => {
    vscode.postMessage({ type: MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST });
  }, [vscode]);
  const reloaded = fullGlobalSettings !== settingsAtOpen.current;

  const sharedLayer = fullGlobalSettings?.workspaceLayerSharedWithUser === true;
  const targetDisabledReason = (
    target: StepPresetSaveTarget
  ): string | undefined => {
    if (target === STEP_PRESET_SAVE_TARGETS.WORKFLOW) {
      return workflowReadOnly ? "This workflow is read-only." : undefined;
    }
    if (globalSettingsReadOnly) return "Settings are read-only.";
    if (target === STEP_PRESET_SAVE_TARGETS.WORKSPACE && sharedLayer) {
      return "No separate workspace settings: ctrlyoke is using your user settings here.";
    }
    return undefined;
  };

  const [name, setName] = useState(() => suggestStepPresetName(step));
  const [description, setDescription] = useState("");
  const [mcp, setMcp] = useState(true);
  const [target, setTarget] = useState<StepPresetSaveTarget>(
    STEP_PRESET_SAVE_TARGETS.WORKFLOW
  );
  const [declared, setDeclared] = useState<Record<string, StepPresetParamForm>>(
    {}
  );
  const [confirmingReplace, setConfirmingReplace] = useState(false);

  const candidates = useMemo(() => paramCandidates(step), [step]);
  const relativePathWarning =
    target !== STEP_PRESET_SAVE_TARGETS.WORKFLOW &&
    hasRelativeWorkflowPath(step);

  const trimmedName = name.trim();
  const nameError = validateStepPresetName(
    trimmedName,
    target,
    BUILT_IN_STEP_PRESETS
  );
  const shadow = nameError
    ? undefined
    : shadowWarning(trimmedName, target, {
        workflow: ownPresets,
        workspace: workspaceLibrary,
        user: userLibrary,
        builtIns: BUILT_IN_STEP_PRESETS,
      });

  const libraryScopeMap = (
    scope:
      | typeof STEP_PRESET_SAVE_TARGETS.USER
      | typeof STEP_PRESET_SAVE_TARGETS.WORKSPACE
  ) => fullGlobalSettings?.stepPresetsByScope?.[scope];
  const existingInTarget: StepPreset | undefined =
    target === STEP_PRESET_SAVE_TARGETS.WORKFLOW
      ? ownPresets?.[trimmedName]
      : libraryScopeMap(target)?.[trimmedName];
  const exists =
    !nameError &&
    existingInTarget !== undefined &&
    Object.prototype.hasOwnProperty.call(
      target === STEP_PRESET_SAVE_TARGETS.WORKFLOW
        ? (ownPresets ?? {})
        : (libraryScopeMap(target) ?? {}),
      trimmedName
    );

  const targetBlocked = targetDisabledReason(target);
  const libraryNotReady =
    target !== STEP_PRESET_SAVE_TARGETS.WORKFLOW &&
    (!reloaded || !libraryScopeMap(target));
  const canSave = !nameError && !targetBlocked && !libraryNotReady;

  const setParam = (param: string, next: StepPresetParamForm | null) =>
    setDeclared((previous) => {
      const copy = { ...previous };
      if (next) copy[param] = next;
      else delete copy[param];
      return copy;
    });

  const write = () => {
    if (!canSave) return;
    const preset = buildStepPresetFromForm(step, workflowConditions, {
      description,
      params: declared,
      mcp,
    });
    if (target === STEP_PRESET_SAVE_TARGETS.WORKFLOW) {
      saveWorkflowStepPreset(trimmedName, preset, { expectExisting: exists });
    } else {
      vscode.postMessage({
        type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
        // One entry per write: the host sets `stepPresets.<name>` in the
        // scope's file and keeps every other entry, including any an
        // untrusted workspace withholds from this dashboard.
        path: `${SETTING_PATHS.STEP_PRESETS}.${trimmedName}`,
        value: preset,
        scope: target,
      });
    }
    onClose();
  };

  const submit = () => {
    if (!canSave) return;
    if (exists && !confirmingReplace) {
      setConfirmingReplace(true);
      return;
    }
    write();
  };

  const targets = [
    STEP_PRESET_SAVE_TARGETS.WORKFLOW,
    STEP_PRESET_SAVE_TARGETS.USER,
    STEP_PRESET_SAVE_TARGETS.WORKSPACE,
  ] as const;

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Save as preset"
      size="md"
      footer={
        confirmingReplace ? (
          <div className="flex w-full items-center justify-end gap-2 whitespace-nowrap">
            <Button
              variant="secondary"
              onClick={() => setConfirmingReplace(false)}
            >
              Back
            </Button>
            <Button variant="danger" onClick={write}>
              Replace
            </Button>
          </div>
        ) : (
          <div className="flex w-full items-center justify-end gap-2 whitespace-nowrap">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" onClick={submit} disabled={!canSave}>
              Save preset
            </Button>
          </div>
        )
      }
    >
      {confirmingReplace ? (
        <p role="alert" className="text-sm text-foreground">
          A preset named '{trimmedName}' already exists in{" "}
          {STEP_PRESET_SAVE_TARGET_LABELS[target].toLowerCase()}. Replace it?
          Steps already added from it are not changed.
        </p>
      ) : (
        <form
          className="space-y-3"
          aria-label="Save as preset"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="min-w-0">
            <label
              htmlFor="save-step-preset-name"
              className="text-xs font-semibold"
            >
              Name
            </label>
            <input
              id="save-step-preset-name"
              className={INPUT_CLASS}
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={nameError ? true : undefined}
              aria-describedby="save-step-preset-name-note"
              autoFocus
            />
            <div id="save-step-preset-name-note" className="mt-1 text-xs">
              {nameError ? (
                <p className="text-error-fg">{nameError}</p>
              ) : shadow ? (
                <p role="status" className="text-warning-fg">
                  {shadow}
                </p>
              ) : null}
            </div>
          </div>

          <div className="min-w-0">
            <label
              htmlFor="save-step-preset-description"
              className="text-xs font-semibold"
            >
              Description
            </label>
            <input
              id="save-step-preset-description"
              className={INPUT_CLASS}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <fieldset className="space-y-1">
            <legend className="text-xs font-semibold">Save to</legend>
            {targets.map((option) => {
              const reason = targetDisabledReason(option);
              return (
                <label
                  key={option}
                  className="flex items-center gap-2 text-sm text-foreground"
                  title={reason}
                >
                  <input
                    type="radio"
                    name="save-step-preset-target"
                    value={option}
                    checked={target === option}
                    disabled={!!reason}
                    onChange={() => setTarget(option)}
                    className="h-3.5 w-3.5 shrink-0 accent-focus-border"
                  />
                  <span>{STEP_PRESET_SAVE_TARGET_LABELS[option]}</span>
                  {reason && (
                    <span className="text-xs text-description-fg">
                      ({reason})
                    </span>
                  )}
                </label>
              );
            })}
            {relativePathWarning && (
              <p role="status" className="text-xs text-warning-fg">
                This step names its workflow by a relative path. A library
                preset resolves it against whichever workspace it is used in.
              </p>
            )}
          </fieldset>

          {candidates.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="text-xs font-semibold">Params</legend>
              <p className="text-xs text-description-fg">
                Check a placeholder to ask for its value each time the preset is
                added. Unchecked ones stay as written.
              </p>
              {candidates.map((param) => {
                const entry = declared[param];
                return (
                  <div key={param} className="space-y-1">
                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <input
                        type="checkbox"
                        checked={!!entry}
                        onChange={(e) =>
                          setParam(
                            param,
                            e.target.checked
                              ? { description: "", default: "" }
                              : null
                          )
                        }
                        className="h-3.5 w-3.5 shrink-0 accent-focus-border"
                      />
                      <code>{`{${param}}`}</code>
                    </label>
                    {entry && (
                      <div className="grid grid-cols-2 gap-2 pl-6">
                        <input
                          className={INPUT_CLASS}
                          aria-label={`Description for ${param}`}
                          placeholder="Description"
                          value={entry.description}
                          onChange={(e) =>
                            setParam(param, {
                              ...entry,
                              description: e.target.value,
                            })
                          }
                        />
                        <input
                          className={INPUT_CLASS}
                          aria-label={`Default for ${param}`}
                          placeholder="Default (blank = required)"
                          value={entry.default}
                          onChange={(e) =>
                            setParam(param, {
                              ...entry,
                              default: e.target.value,
                            })
                          }
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </fieldset>
          )}

          <label className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={mcp}
              onChange={(e) => setMcp(e.target.checked)}
              className="h-3.5 w-3.5 shrink-0 accent-focus-border"
            />
            <span>Available to agents (MCP)</span>
          </label>

          {libraryNotReady && !targetBlocked && (
            <p className="text-xs text-description-fg">
              Loading the current library…
            </p>
          )}
        </form>
      )}
    </Modal>
  );
};

/** Hosts the dialog; mount once. Opened through `useSaveStepPresetStore`. */
export const SaveStepPresetModal: React.FC = () => {
  const step = useSaveStepPresetStore((s) => s.step);
  const close = useSaveStepPresetStore((s) => s.close);
  if (!step) return null;
  return <SaveStepPresetForm step={step} onClose={close} />;
};
