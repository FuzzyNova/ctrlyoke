import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  DASHBOARD_HOST_CAPABILITIES,
  KEYBOARD_KEYS,
  TEMPLATE_VARIABLE_TYPES,
  WORKSPACE_ENTRY_KINDS,
} from "@root/types/DashboardConstants";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import { useUiStore } from "@store/uiStore";
import type { TemplateVariable } from "@store/uiStore";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "../../types/messages";
import { Button, Modal } from "../shared";
import { TemplateVariableField } from "./TemplateVariableField";

type PresetParams = NonNullable<StepPreset["params"]>;

/** One declared preset param as the template dialog's variable control shape. */
export function presetParamToVariable(
  name: string,
  meta: PresetParams[string]
): TemplateVariable {
  return {
    name,
    type: meta.type ?? TEMPLATE_VARIABLE_TYPES.TEXT,
    description: meta.description,
    default: meta.default,
    options: meta.options,
    multiline: meta.multiline,
    // A param with no default is required (decision 3).
    required: meta.default === undefined,
  };
}

/** The values a form starts with: defaults, and the first option of a select. */
export function seedPresetParamValues(
  params: PresetParams
): Record<string, string> {
  const seed: Record<string, string> = {};
  for (const [name, meta] of Object.entries(params)) {
    if (meta.default !== undefined) seed[name] = meta.default;
    else if (meta.type === TEMPLATE_VARIABLE_TYPES.SELECT && meta.options?.[0])
      seed[name] = meta.options[0];
  }
  return seed;
}

/** Whether every required param has a non-blank value. */
export function presetParamsSatisfied(
  params: PresetParams,
  values: Readonly<Record<string, string>>
): boolean {
  return Object.entries(params).every(
    ([name, meta]) =>
      meta.default !== undefined || (values[name] ?? "").trim() !== ""
  );
}

interface StepPresetParamsModalProps {
  presetName: string;
  params: PresetParams;
  onSubmit: (values: Record<string, string>) => void;
  onClose: () => void;
  /** Values the form starts with instead of the defaults (editing a linked step). */
  initialValues?: Readonly<Record<string, string>>;
  /** Replaces the **Add "<name>"** title. */
  title?: string;
  /** Replaces the **Add step** button label. */
  submitLabel?: string;
}

/**
 * The **Add "<name>"** form a step preset with params opens before it inserts.
 * Reuses the template dialog's variable controls for each param. Submit is
 * disabled while a required param (one with no default) is blank.
 */
export const StepPresetParamsModal: React.FC<StepPresetParamsModalProps> = ({
  presetName,
  params,
  onSubmit,
  onClose,
  initialValues,
  title,
  submitLabel = "Add step",
}) => {
  const heading = title ?? `Add "${presetName}"`;
  const vscode = useVsCodeApi();
  const canSelectWorkspacePath = useUiStore((state) =>
    state.hostCapabilities.includes(
      DASHBOARD_HOST_CAPABILITIES.selectWorkspacePath
    )
  );
  const fileBrowserState = useUiStore((s) => s.fileBrowserState);
  const openFileBrowser = useUiStore((s) => s.openFileBrowser);
  const templateFileSelection = useUiStore((s) => s.templateFileSelection);
  const setTemplateFileSelection = useUiStore(
    (s) => s.setTemplateFileSelection
  );

  const variables = useMemo(
    () =>
      Object.entries(params).map(([name, meta]) =>
        presetParamToVariable(name, meta)
      ),
    [params]
  );
  const [values, setValues] = useState(() => ({
    ...seedPresetParamValues(params),
    ...initialValues,
  }));
  const canSubmit = presetParamsSatisfied(params, values);

  const setValue = useCallback((name: string, value: string) => {
    setValues((previous) => ({ ...previous, [name]: value }));
  }, []);

  // The native picker answers through the shared selection slot.
  useEffect(() => {
    if (!templateFileSelection) return;
    if (!(templateFileSelection.variable in params)) return;
    setValue(templateFileSelection.variable, templateFileSelection.path);
    setTemplateFileSelection(null);
  }, [templateFileSelection, params, setValue, setTemplateFileSelection]);

  const handleBrowse = useCallback(
    (variable: TemplateVariable) => {
      const isDirectory = variable.type === WORKSPACE_ENTRY_KINDS.DIRECTORY;
      if (!canSelectWorkspacePath) {
        openFileBrowser({
          mode: isDirectory
            ? WORKSPACE_ENTRY_KINDS.DIRECTORY
            : WORKSPACE_ENTRY_KINDS.FILE,
          onSelect: (path) => setValue(variable.name, path),
        });
        return;
      }
      vscode.postMessage({
        type: MESSAGE_TYPES.BROWSE_TEMPLATE_FILE,
        variable: variable.name,
        selectFolder: isDirectory,
      });
    },
    [canSelectWorkspacePath, openFileBrowser, setValue, vscode]
  );

  const submit = useCallback(() => {
    if (canSubmit) onSubmit(values);
  }, [canSubmit, onSubmit, values]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (
      !e.repeat &&
      e.key === KEYBOARD_KEYS.ENTER &&
      e.target instanceof HTMLInputElement
    ) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <Modal
      isOpen={!fileBrowserState}
      onClose={onClose}
      title={heading}
      size="md"
      wrapTitle
      footer={
        <div className="flex items-center justify-end gap-2 whitespace-nowrap">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} disabled={!canSubmit}>
            {submitLabel}
          </Button>
        </div>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => e.preventDefault()}
        aria-label={heading}
      >
        {variables.map((variable) => (
          <TemplateVariableField
            key={variable.name}
            idPrefix="step-preset-param"
            variable={variable}
            value={values[variable.name] ?? ""}
            values={values}
            onChange={setValue}
            onBrowse={handleBrowse}
            multiline={
              !!variable.multiline &&
              variable.type !== TEMPLATE_VARIABLE_TYPES.SELECT &&
              variable.type !== WORKSPACE_ENTRY_KINDS.FILE &&
              variable.type !== WORKSPACE_ENTRY_KINDS.DIRECTORY
            }
            onKeyDown={handleKeyDown}
          />
        ))}
      </form>
    </Modal>
  );
};
