import { useOpenWorkflowValue } from "@hooks/useOpenWorkflowValue";
import { DRAWER_PAGES } from "../../types/drawerPages";
import React from "react";
import { useEditorStore } from "../../store/editorStore";
import { useSettingsStore } from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import { FOOTER_PICKERS, SESSION_ID_SENTINELS } from "../../types/messages";
import {
  getResumeSessionOptions,
  resumeSessionSelection,
} from "../../types/dropdownNamespaces";
import { CustomSelect } from "../shared";
import { FooterQuickPicker } from "./FooterQuickPicker";
import {
  INHERIT_DEFAULT_OPTION,
  PICKER_SHORTCUT_TARGETS,
  PROMPT_PROPERTIES,
  RESUME_SESSION_SELECTIONS,
} from "@root/types/DashboardConstants";
import { RESUME_SESSION_OPTIONS_META } from "@root/types/SchemaUiMetadata";
import { Icon } from "../shared/Icon";

interface ContextQuickPickerProps {
  isNarrow: boolean;
  showLabel: boolean;
  disabled?: boolean;
  disabledReason?: string;
}

export const ContextQuickPicker: React.FC<ContextQuickPickerProps> = ({
  isNarrow,
  showLabel,
  disabled = false,
  disabledReason,
}) => {
  const properties = useEditorStore((s) => s.properties);
  const setProperty = useEditorStore((s) => s.setProperty);
  const globalSettings = useSettingsStore((s) => s.globalSettings);
  const workflowProperties = useSettingsStore((s) => s.workflowProperties);
  const footerOpenPicker = useUiStore((s) => s.footerOpenPicker);
  const setFooterOpenPicker = useUiStore((s) => s.setFooterOpenPicker);

  const isOpen = footerOpenPicker === FOOTER_PICKERS.CONTEXT;
  const workflowValueAction = useOpenWorkflowValue(
    DRAWER_PAGES.HARNESS,
    isNarrow,
    () => setFooterOpenPicker(null)
  );
  const isOverride = properties.resumeSession !== undefined;

  // ── valueLabel builder ────────────────────────────────────────────────────
  const effectiveResume =
    properties.resumeSession !== undefined
      ? properties.resumeSession
      : (workflowProperties.resumeSession ?? globalSettings.resumeSession);

  const effectiveSessionId =
    properties.resumeSession !== undefined
      ? properties.sessionId
      : workflowProperties.sessionId;

  const effectiveIsFinal =
    effectiveSessionId === SESSION_ID_SENTINELS.FINAL_STEP;

  const valueLabel = effectiveResume
    ? effectiveIsFinal
      ? "final"
      : "resume"
    : "new";

  // The tint shows the effective value even while dimmed (inherited); an
  // override drops the dimming, as in `PermissionsQuickPicker`.
  const effectiveSelection = effectiveResume
    ? effectiveIsFinal
      ? SESSION_ID_SENTINELS.FINAL_STEP
      : RESUME_SESSION_SELECTIONS.YES
    : RESUME_SESSION_SELECTIONS.NO;
  const visual = RESUME_SESSION_OPTIONS_META[effectiveSelection].visual;

  // ── Resume Session dropdown state ─────────────────────────────────────────
  const resolvedResumeSession =
    workflowProperties.resumeSession ?? globalSettings.resumeSession;
  const resolvedSessionId = workflowProperties.sessionId;
  const defaultResumeSessionLabel =
    resolvedResumeSession &&
    resolvedSessionId === SESSION_ID_SENTINELS.FINAL_STEP
      ? "Inherit (Final Step Session)"
      : `Inherit (${resolvedResumeSession ? "Yes" : "No"})`;

  const resumeSessionValue =
    properties.resumeSession === undefined
      ? INHERIT_DEFAULT_OPTION
      : properties.sessionId === SESSION_ID_SENTINELS.FINAL_STEP &&
          properties.resumeSession
        ? SESSION_ID_SENTINELS.FINAL_STEP
        : properties.resumeSession
          ? RESUME_SESSION_SELECTIONS.YES
          : RESUME_SESSION_SELECTIONS.NO;

  const handleResumeSessionChange = (v: string) => {
    const next = resumeSessionSelection(v, properties.sessionId);
    setProperty(PROMPT_PROPERTIES.RESUME_SESSION, next.resumeSession);
    setProperty(PROMPT_PROPERTIES.SESSION_ID, next.sessionId);

    setFooterOpenPicker(
      v === RESUME_SESSION_SELECTIONS.YES ? FOOTER_PICKERS.CONTEXT : null
    );
  };

  // ── Session ID input ──────────────────────────────────────────────────────
  const isSessionIdActive =
    properties.resumeSession === true &&
    properties.sessionId !== SESSION_ID_SENTINELS.FINAL_STEP;

  const isSessionIdDefault = properties.resumeSession === undefined;
  const sessionIdDisplayValue = isSessionIdActive
    ? (properties.sessionId ?? "")
    : isSessionIdDefault &&
        resolvedResumeSession &&
        resolvedSessionId !== SESSION_ID_SENTINELS.FINAL_STEP
      ? (resolvedSessionId ?? "")
      : "";

  return (
    <FooterQuickPicker
      isNarrow={isNarrow}
      showLabel={showLabel}
      icon={
        <Icon
          name={visual.codicon}
          className={`codicon-sm transition-opacity ${visual.color} ${
            isOverride ? "" : "opacity-40"
          }`}
        />
      }
      valueLabel={valueLabel}
      isOverride={isOverride}
      isOpen={isOpen}
      onToggle={() =>
        setFooterOpenPicker(isOpen ? null : FOOTER_PICKERS.CONTEXT)
      }
      onClose={() => setFooterOpenPicker(null)}
      title={`Prompt resume session: ${valueLabel}`}
      heading="Prompt Resume Session"
      popupMinWidth="260px"
      disabled={disabled}
      disabledReason={disabledReason}
      shortcutTarget={PICKER_SHORTCUT_TARGETS.STEP_RESUME}
    >
      <div className="flex flex-col gap-3 p-3">
        <div className="flex flex-col gap-1.5">
          <CustomSelect
            {...workflowValueAction}
            shortcutTarget={PICKER_SHORTCUT_TARGETS.STEP_RESUME}
            onRequestClose={() => setFooterOpenPicker(null)}
            value={resumeSessionValue}
            onChange={handleResumeSessionChange}
            schemaPath="resumeSession"
            options={[...getResumeSessionOptions(defaultResumeSessionLabel)]}
            dropdownMaxHeight="200px"
            inline={true}
          />
          {/* Session ID input — always visible, grayed when not applicable */}
          <div
            className={
              isSessionIdActive ? "" : "opacity-50 pointer-events-none"
            }
          >
            <input
              type="text"
              aria-label="Session ID"
              value={sessionIdDisplayValue}
              onChange={(e) => setProperty("sessionId", e.target.value)}
              disabled={!isSessionIdActive}
              placeholder="Session ID (e.g. 1)"
              className="w-full px-2 text-xs bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border h-(--cy-input-height)"
            />
          </div>
        </div>
      </div>
    </FooterQuickPicker>
  );
};
