import { copyWorkflowOptions } from "@hooks/copyWorkflowOptions";
import { useIsViewingInlineProjection } from "../../hooks/useIsViewingInlineProjection";
import React, { useCallback, useEffect, useRef } from "react";
import { editorTargetKey, useEditorStore } from "@store/editorStore";
import { useEditorWorktreeCatalog } from "../../hooks/useEditorWorktreeCatalog";
import { useSettingsStore } from "@store/settingsStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { useInlineCopyStore } from "@store/inlineCopyStore";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useInlineProjectionReadOnly } from "@hooks/useIsViewingInlineProjection";
import {
  editedWrapperSegment,
  openInlineWorkflowStep,
  openNewInlineWorkflow,
} from "@utils/inlineWrapperEditor";
import { runtimeChildKey } from "@root/utils/ChildRunIdentity";
import {
  openChildRunAddress,
  stepChildRunAddress,
} from "@utils/inlineAddressNavigation";
import { InlineWorkflowSummaryCard } from "./InlineWorkflowSummaryCard";
import { useWorkflowFilePicker } from "@hooks/useSubWorkflowFilePicker";
import {
  CONDITION_ACTIONS,
  FINAL_STEP_PHASES,
  EDITOR_TARGET_KINDS,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  INLINE_COPY_TARGETS,
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_PROJECTION_UI_TEXT,
  INLINE_WORKFLOW_CARD_TEXT,
  STEP_COLOR_MODES,
  SUB_WORKFLOW_EDITOR_FORMS,
  SUB_WORKFLOW_EDITOR_LABELS,
  STEP_STATUS,
  type SubWorkflowEditorForm,
} from "@root/types/DashboardConstants";
import { isSubWorkflowStep, type WorkflowKey } from "@root/types/CtrlYokeTypes";
import {
  SCRIPT_STEP_CONDITION_ACTION_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";
import { startedSubWorkflowRuntime } from "@utils/subWorkflowOpenTarget";
import { MESSAGE_TYPES } from "../../types/messages";
import type {
  NormalizeSubWorkflowStepFileMessage,
  SelectSubWorkflowStepFileMessage,
} from "@root/types/WebviewMessageTypes";
import { schemaAriaLabel, schemaTitle } from "@utils/schemaPropertyLabels";
import { CustomSelect } from "../shared/CustomSelect";
import { Button } from "../shared/Button";
import { ModeSwitch, type ModeSwitchOption } from "../shared/ModeSwitch";
import { WorkflowVariableValue } from "../shared/WorkflowVariableValue";
import { toForwardSlashPath } from "../shared/fileBrowserShared";
import { StepColorField } from "./StepColorField";
import { Icon } from "../shared/Icon";
import { useInlineExtractStore } from "@store/inlineExtractStore";
import { InlineExtractModal } from "./InlineExtractModal";
import { InlineCopyConfirmModal } from "./InlineCopyConfirmModal";

/**
 * Control ids, kept as literals in webview source: the schema round-trip
 * suite (`schemaUiPropertyRoundTrip`) scans this tree for them, so a removed
 * control fails there instead of leaving its property uneditable.
 */
export const SUB_WORKFLOW_EDITOR_CONTROL_IDS = {
  formFile: "sub-workflow-step-form-file",
  formInline: "sub-workflow-step-form-inline",
  newInline: "sub-workflow-step-new-inline",
  copyFromExisting: "sub-workflow-step-copy-existing",
  inlineCopy: "sub-workflow-step-inline-copy",
  file: "sub-workflow-step-file",
  browse: "sub-workflow-step-browse",
  onFail: "sub-workflow-step-on-fail",
} as const;

const FORM_OPTIONS: readonly ModeSwitchOption<SubWorkflowEditorForm>[] = [
  {
    value: SUB_WORKFLOW_EDITOR_FORMS.FILE,
    id: SUB_WORKFLOW_EDITOR_CONTROL_IDS.formFile,
    label: SUB_WORKFLOW_EDITOR_LABELS.formFile,
    title: SUB_WORKFLOW_EDITOR_LABELS.formFileTitle,
    icon: "file",
  },
  {
    value: SUB_WORKFLOW_EDITOR_FORMS.INLINE,
    id: SUB_WORKFLOW_EDITOR_CONTROL_IDS.formInline,
    label: SUB_WORKFLOW_EDITOR_LABELS.formInline,
    title: SUB_WORKFLOW_EDITOR_LABELS.formInlineTitle,
    icon: "edit",
  },
];

const WORKFLOW_PATH_SCHEMA_PATH = "steps[].workflow";
const ON_FAIL_SCHEMA_PATH = "steps[].onFail";
const ON_FAIL_OPTIONS = toSelectOptions(
  SCRIPT_STEP_CONDITION_ACTION_OPTIONS_META,
  ON_FAIL_SCHEMA_PATH
);

interface SubWorkflowStepFieldsProps {
  disabled: boolean;
}

/**
 * Workflow mode's Source switch: File / Inline (D13). The form is read from the
 * step's `workflow` shape. An inline definition is edited in its own
 * projection, so there is nothing else to switch here.
 */
export const SubWorkflowFormBar: React.FC<SubWorkflowStepFieldsProps> = ({
  disabled,
}) => {
  const inline = useEditorStore((s) => s.subWorkflowInline);
  const setSubWorkflowForm = useEditorStore((s) => s.setSubWorkflowForm);
  return (
    <div
      data-add-step-focus
      className="flex flex-wrap items-center gap-2 border-b border-panel-border bg-editor-bg px-3 py-1.5 cy-no-select"
    >
      <ModeSwitch
        ariaLabel={SUB_WORKFLOW_EDITOR_LABELS.form}
        options={FORM_OPTIONS}
        value={
          inline === null
            ? SUB_WORKFLOW_EDITOR_FORMS.FILE
            : SUB_WORKFLOW_EDITOR_FORMS.INLINE
        }
        onChange={setSubWorkflowForm}
        disabled={disabled}
      />
    </div>
  );
};

/**
 * The step editor's Workflow-mode fields. The File form takes the
 * `workflow` path (typed, with `/` separators, or picked); the Inline form
 * shows **New inline workflow** while the step has no definition and a
 * summary card with **Edit inline workflow →** once it has one. Both take
 * `onFail` and the color. Name and enabled live in the editor header, shared
 * with every step kind.
 */
export const SubWorkflowStepFields: React.FC<SubWorkflowStepFieldsProps> = ({
  disabled,
}) => {
  const vscode = useVsCodeApi();
  // The host refuses the file picker and the typed-path check while an inline
  // workflow is open; the typed path itself still saves.
  const isInlineProjection = useIsViewingInlineProjection();
  const subWorkflowPath = useEditorStore((s) => s.subWorkflowPath);
  const subWorkflowOnFail = useEditorStore((s) => s.subWorkflowOnFail);
  const subWorkflowInline = useEditorStore((s) => s.subWorkflowInline);
  const selectionTarget = useEditorStore((s) => s.selectionTarget);
  const isDirty = useEditorStore((s) => s.isDirty);
  const editedStep = useWorkflowStore((s) =>
    selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP
      ? s.finalStep
      : selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
        ? s.steps[selectionTarget.index]
        : undefined
  );
  const finalStepStatus = useWorkflowStore((s) => s.finalStepStatus);
  const projectionReadOnly = useInlineProjectionReadOnly();
  const displayedAddress = useUiStore((s) => s.displayedViewAddress);
  const inlineFrames = useUiStore((s) => s.inlineFrames);
  const recentWorkflows = useUiStore((s) => s.recentWorkflows);
  const recentWorkflowsLoaded = useUiStore((s) => s.recentWorkflowsLoaded);
  const copySource = useInlineCopyStore((s) => s.sourceInfo);
  const extractPending = useInlineExtractStore((s) => s.pending !== null);
  const extractOpen = useInlineExtractStore((s) => s.context !== null);
  const copyPending = useInlineCopyStore((s) => s.pending !== null);
  const pathError = useEditorStore((s) => s.validationErrors.subWorkflowPath);
  const setSubWorkflowPath = useEditorStore((s) => s.setSubWorkflowPath);
  const setValidationRequest = useEditorStore(
    (s) => s.setSubWorkflowPathValidationRequest
  );
  const setSubWorkflowOnFail = useEditorStore((s) => s.setSubWorkflowOnFail);
  // An inline child's root `worktree` resolves against the containing
  // workflow, with the library under it until a save copies one in.
  const worktreePresets = useEditorWorktreeCatalog();
  const stepColorMode = useSettingsStore((s) => s.globalSettings.stepColorMode);
  const validationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const validationRequestSequence = useRef(0);
  const validateTypedPath = useCallback(
    (filePath: string) => {
      if (validationTimer.current) clearTimeout(validationTimer.current);
      validationTimer.current = null;
      if (!filePath.trim()) {
        setValidationRequest(null);
        useEditorStore.getState().clearValidationError("subWorkflowPath");
        return;
      }
      const requestId = `sub-workflow-path-${++validationRequestSequence.current}`;
      setValidationRequest({ requestId, filePath });
      const message: NormalizeSubWorkflowStepFileMessage = {
        type: MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
        filePath,
        validationOnly: true,
        requestId,
      };
      vscode.postMessage(message);
    },
    [setValidationRequest, vscode]
  );

  useEffect(() => {
    if (subWorkflowInline !== null || disabled || isInlineProjection) {
      setValidationRequest(null);
      return;
    }
    if (validationTimer.current) clearTimeout(validationTimer.current);
    if (!subWorkflowPath.trim()) {
      setValidationRequest(null);
      useEditorStore.getState().clearValidationError("subWorkflowPath");
      return;
    }
    validationTimer.current = setTimeout(() => {
      validateTypedPath(subWorkflowPath);
      validationTimer.current = null;
    }, 400);
    return () => {
      if (validationTimer.current) clearTimeout(validationTimer.current);
      validationTimer.current = null;
    };
  }, [
    disabled,
    isInlineProjection,
    setValidationRequest,
    subWorkflowInline,
    subWorkflowPath,
    validateTypedPath,
  ]);

  // The Copy from existing… list is the dashboard's workflow list; ask for it
  // once if no list has arrived yet. The lineage being edited cannot be copied
  // into itself, so it is left out, and so are child lineages: a child's head
  // is the run its parent's step launched, not a workflow anyone authored.
  const editedWorkflowKey = displayedAddress?.workflowKey;
  const copyOptions = copyWorkflowOptions(recentWorkflows, editedWorkflowKey);
  const wantsCopyList = subWorkflowInline?.definition === undefined;
  useEffect(() => {
    if (subWorkflowInline !== null && wantsCopyList && !recentWorkflowsLoaded) {
      vscode.postMessage({ type: MESSAGE_TYPES.GET_RECENT_WORKFLOWS });
    }
  }, [recentWorkflowsLoaded, subWorkflowInline, vscode, wantsCopyList]);
  // An answer for a closed editor must not reopen its confirmation.
  useEffect(
    () => () => {
      useInlineCopyStore.getState().dismiss(INLINE_COPY_TARGETS.EDITOR);
      useInlineExtractStore.getState().dismiss();
    },
    []
  );

  const targetKind = selectionTarget.kind;
  const targetIndex =
    selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
      ? selectionTarget.index
      : undefined;
  const hasDefinition =
    subWorkflowInline?.definition !== undefined && subWorkflowInline !== null;
  useEffect(() => {
    const store = useInlineCopyStore.getState();
    if (
      displayedAddress &&
      hasDefinition &&
      (targetKind === FINAL_STEP_PHASES.QUEUE ||
        targetKind === FINAL_STEP_PHASES.FINAL_STEP)
    ) {
      store.loadSource(
        displayedAddress,
        targetKind === FINAL_STEP_PHASES.QUEUE
          ? { phase: FINAL_STEP_PHASES.QUEUE, index: targetIndex! }
          : { phase: FINAL_STEP_PHASES.FINAL_STEP }
      );
    } else {
      store.clearSource();
    }
    return () => store.clearSource();
  }, [displayedAddress, hasDefinition, targetKind, targetIndex]);

  const copyBlockedReason = projectionReadOnly
    ? projectionReadOnly.message
    : displayedAddress === null
      ? INLINE_WORKFLOW_CARD_TEXT.COPY_NO_ADDRESS
      : undefined;

  // Both pickers answer through the backend, which builds the reference the
  // step stores exactly as the queue entries build theirs (workspace-relative,
  // refused outside the workspace), so the panel and the hosted browser save
  // the same path. The request names the editor target it was made for; the
  // reply echoes it and is dropped if the editor has moved on
  // (SUB_WORKFLOW_STEP_FILE_SELECTED in the inbound router).
  const requestNativePick = useCallback(
    (targetKey: string) => {
      const message: SelectSubWorkflowStepFileMessage = {
        type: MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE,
        targetKey,
      };
      vscode.postMessage(message);
    },
    [vscode]
  );
  const { requestWorkflowFile, workflowFilePickerModal } =
    useWorkflowFilePicker<string>({
      requestNativePick,
      modalLabels: () => ({
        title: SUB_WORKFLOW_EDITOR_LABELS.pickerTitle,
        actionLabel: SUB_WORKFLOW_EDITOR_LABELS.pickerAction,
      }),
      onHostedSelect: (filePath, targetKey) => {
        const message: NormalizeSubWorkflowStepFileMessage = {
          type: MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
          filePath,
          targetKey,
        };
        vscode.postMessage(message);
      },
    });

  const colorField = stepColorMode !== STEP_COLOR_MODES.NONE && (
    <div className="mt-4 rounded-sm border border-panel-border p-3">
      <StepColorField idPrefix="sub-workflow-step" />
    </div>
  );

  const fileField = (
    <div className="flex flex-col gap-1">
      <label
        htmlFor={SUB_WORKFLOW_EDITOR_CONTROL_IDS.file}
        className="text-xs font-medium text-foreground"
        title={schemaTitle(
          WORKFLOW_PATH_SCHEMA_PATH,
          undefined,
          SUB_WORKFLOW_EDITOR_LABELS.fileTitle
        )}
      >
        {SUB_WORKFLOW_EDITOR_LABELS.file}
      </label>
      <div className="flex items-center gap-2">
        <input
          type="text"
          id={SUB_WORKFLOW_EDITOR_CONTROL_IDS.file}
          aria-label={schemaAriaLabel(
            SUB_WORKFLOW_EDITOR_LABELS.file,
            WORKFLOW_PATH_SCHEMA_PATH
          )}
          aria-invalid={pathError ? true : undefined}
          value={subWorkflowPath}
          onChange={(event) =>
            setSubWorkflowPath(toForwardSlashPath(event.target.value))
          }
          onBlur={() => {
            if (!isInlineProjection) validateTypedPath(subWorkflowPath);
          }}
          placeholder={SUB_WORKFLOW_EDITOR_LABELS.filePlaceholder}
          disabled={disabled}
          spellCheck={false}
          className="min-w-0 flex-1 px-2 py-1 text-sm font-mono bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border disabled:opacity-50"
        />
        <Button
          id={SUB_WORKFLOW_EDITOR_CONTROL_IDS.browse}
          variant="secondary"
          size="sm"
          onClick={() =>
            requestWorkflowFile(
              editorTargetKey(
                useEditorStore.getState().selectionTarget,
                useWorkflowStore.getState().steps,
                useUiStore.getState().appliedViewAddress
              )
            )
          }
          disabled={disabled || isInlineProjection}
          title={
            isInlineProjection
              ? INLINE_PROJECTION_UI_TEXT.BROWSE_UNAVAILABLE_TOOLTIP
              : SUB_WORKFLOW_EDITOR_LABELS.browseTitle
          }
        >
          {SUB_WORKFLOW_EDITOR_LABELS.browse}
        </Button>
      </div>
      <Button
        id={SUB_WORKFLOW_EDITOR_CONTROL_IDS.inlineCopy}
        variant="secondary"
        size="sm"
        className="self-start"
        onClick={() =>
          useInlineCopyStore.getState().request({
            kind: INLINE_COPY_REQUEST_SOURCE_KINDS.FILE,
            path: subWorkflowPath.trim(),
          })
        }
        disabled={
          disabled ||
          copyPending ||
          !subWorkflowPath.trim() ||
          copyBlockedReason !== undefined
        }
        title={
          copyBlockedReason ??
          (subWorkflowPath.trim()
            ? INLINE_WORKFLOW_CARD_TEXT.INLINE_A_COPY_TITLE
            : INLINE_WORKFLOW_CARD_TEXT.INLINE_A_COPY_EMPTY_PATH)
        }
      >
        {INLINE_WORKFLOW_CARD_TEXT.INLINE_A_COPY}
      </Button>
      {pathError && (
        <div
          className="flex items-center gap-1 px-2 py-1 text-xs"
          role="alert"
          style={{
            color: "var(--vscode-editorWarning-foreground)",
            backgroundColor: "var(--vscode-editor-background)",
            borderTop:
              "1px solid var(--vscode-widget-border, var(--vscode-panel-border))",
          }}
        >
          <Icon name="warning" style={{ fontSize: "11px" }} />
          <span>{pathError}</span>
        </div>
      )}
    </div>
  );

  // The finalStep's live status is kept beside the step, not on it.
  const liveStatus =
    selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP
      ? finalStepStatus
      : editedStep?.status;
  // A started wrapper's definition is frozen; its child run is the thing to
  // open. Shared with the step row's drill-in (`resolveSubWorkflowOpenTarget`).
  const startedChild = startedSubWorkflowRuntime(editedStep, liveStatus);
  const startedReason = startedChild
    ? INLINE_PROJECTION_READ_ONLY_MESSAGES[
        INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
      ]
    : undefined;
  // Why Extract and Refresh cannot act on this step: the inline view would be
  // read-only for it (started step, or a read-only frame).
  const mutationBlockedReason = startedReason ?? copyBlockedReason;
  const childRunAddress = stepChildRunAddress(
    startedChild,
    displayedAddress,
    inlineFrames
  );
  const savedInline =
    editedStep &&
    isSubWorkflowStep(editedStep) &&
    typeof editedStep.workflow !== "string"
      ? editedStep.workflow
      : undefined;
  const extractNeedsSave =
    isDirty ||
    !savedInline ||
    JSON.stringify(savedInline) !==
      JSON.stringify(subWorkflowInline?.definition);
  const segment = editedWrapperSegment();
  const fileSnapshot =
    editedStep &&
    isSubWorkflowStep(editedStep) &&
    typeof editedStep.workflow === "string" &&
    editedStep.workflow === subWorkflowPath
      ? editedStep.resolvedWorkflow
      : undefined;
  const sourceStates = useUiStore((state) => state.resolvedWorkflowSources);
  const isPresetTarget = selectionTarget.kind === EDITOR_TARGET_KINDS.PRESET;
  const editDisabledReason =
    projectionReadOnly?.message ??
    (isPresetTarget
      ? INLINE_WORKFLOW_CARD_TEXT.PRESET_UNAVAILABLE
      : disabled
        ? INLINE_WORKFLOW_CARD_TEXT.EDIT_MANAGED
        : segment === undefined
          ? INLINE_WORKFLOW_CARD_TEXT.EDIT_SAVE_FIRST
          : undefined);
  const newDisabledReason = projectionReadOnly
    ? projectionReadOnly.message
    : isPresetTarget
      ? INLINE_WORKFLOW_CARD_TEXT.PRESET_UNAVAILABLE
      : INLINE_WORKFLOW_CARD_TEXT.NEW_HINT;

  // The select's own trigger carries a title that would hide this wrapper's,
  // so the reason for a disabled list goes to both.
  const copyFromExistingTitle = isPresetTarget
    ? INLINE_WORKFLOW_CARD_TEXT.PRESET_UNAVAILABLE
    : (copyBlockedReason ??
      (copyOptions.length === 0
        ? INLINE_WORKFLOW_CARD_TEXT.COPY_FROM_EXISTING_NONE
        : INLINE_WORKFLOW_CARD_TEXT.COPY_FROM_EXISTING_TITLE));

  const inlineField =
    subWorkflowInline === null ? null : subWorkflowInline.definition ===
      undefined ? (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          id={SUB_WORKFLOW_EDITOR_CONTROL_IDS.newInline}
          variant="secondary"
          size="sm"
          onClick={() => openNewInlineWorkflow(vscode)}
          disabled={disabled || projectionReadOnly !== null || isPresetTarget}
          title={newDisabledReason}
        >
          {INLINE_WORKFLOW_CARD_TEXT.NEW}
        </Button>
        <div className="min-w-40" title={copyFromExistingTitle}>
          <CustomSelect
            id={SUB_WORKFLOW_EDITOR_CONTROL_IDS.copyFromExisting}
            triggerTitle={copyFromExistingTitle}
            value=""
            options={[
              {
                value: "",
                label: INLINE_WORKFLOW_CARD_TEXT.COPY_FROM_EXISTING,
                disabled: true,
              },
              ...copyOptions,
            ]}
            onChange={(workflowKey) => {
              if (!workflowKey) return;
              useInlineCopyStore.getState().request({
                kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
                workflowKey: workflowKey as WorkflowKey,
              });
            }}
            disabled={
              disabled ||
              isPresetTarget ||
              copyPending ||
              copyOptions.length === 0 ||
              copyBlockedReason !== undefined
            }
          />
        </div>
      </div>
    ) : (
      <InlineWorkflowSummaryCard
        definition={subWorkflowInline.definition}
        presets={worktreePresets}
        onEdit={() => {
          if (segment !== undefined) openInlineWorkflowStep(vscode, segment);
        }}
        {...(editDisabledReason
          ? { disabled: true as const, disabledReason: editDisabledReason }
          : { disabled: false as const })}
        started={
          startedChild
            ? {
                hasChildRun: runtimeChildKey(startedChild) !== undefined,
                onViewRun: childRunAddress
                  ? () => openChildRunAddress(vscode, childRunAddress)
                  : null,
                childRunPending:
                  editedStep?._runtime?.completedAt === undefined &&
                  (liveStatus === STEP_STATUS.RUNNING ||
                    liveStatus === STEP_STATUS.SENT),
              }
            : undefined
        }
      >
        <Button
          variant="secondary"
          size="sm"
          disabled={
            disabled ||
            isPresetTarget ||
            !!startedChild ||
            extractPending ||
            copyPending ||
            extractNeedsSave ||
            mutationBlockedReason !== undefined ||
            segment === undefined
          }
          title={
            (isPresetTarget
              ? INLINE_WORKFLOW_CARD_TEXT.PRESET_UNAVAILABLE
              : undefined) ??
            startedReason ??
            (extractNeedsSave
              ? INLINE_WORKFLOW_CARD_TEXT.EXTRACT_SAVE_FIRST
              : copyBlockedReason)
          }
          onClick={() => {
            if (selectionTarget.kind === FINAL_STEP_PHASES.QUEUE)
              useInlineExtractStore.getState().open({
                phase: FINAL_STEP_PHASES.QUEUE,
                index: selectionTarget.index,
              });
            else if (selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP)
              useInlineExtractStore
                .getState()
                .open({ phase: FINAL_STEP_PHASES.FINAL_STEP });
            useInlineExtractStore.getState().request();
          }}
        >
          {INLINE_WORKFLOW_CARD_TEXT.EXTRACT}
        </Button>
        {copySource?.exists && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              useInlineCopyStore.getState().request(copySource.provenance, true)
            }
            disabled={
              disabled ||
              !!startedChild ||
              copyPending ||
              extractPending ||
              mutationBlockedReason !== undefined
            }
            title={mutationBlockedReason}
          >
            {INLINE_WORKFLOW_CARD_TEXT.REFRESH_FROM} {copySource.label}
          </Button>
        )}
      </InlineWorkflowSummaryCard>
    );

  return (
    <div className="flex flex-col gap-3">
      {subWorkflowInline === null ? (
        <>
          {fileField}
          {fileSnapshot && (
            <InlineWorkflowSummaryCard
              definition={fileSnapshot.definition}
              presets={fileSnapshot.definition.worktreePresets}
              filePath={subWorkflowPath}
              sourceState={segment ? sourceStates[segment] : undefined}
              onEdit={() => {
                if (segment) openInlineWorkflowStep(vscode, segment);
              }}
              {...(editDisabledReason
                ? {
                    disabled: true as const,
                    disabledReason: editDisabledReason,
                  }
                : { disabled: false as const })}
            />
          )}
        </>
      ) : (
        inlineField
      )}
      <div className="flex flex-col gap-1">
        <label
          htmlFor={SUB_WORKFLOW_EDITOR_CONTROL_IDS.onFail}
          className="text-xs font-medium text-foreground"
          title={schemaTitle(
            ON_FAIL_SCHEMA_PATH,
            undefined,
            SUB_WORKFLOW_EDITOR_LABELS.onFailTitle
          )}
        >
          {SUB_WORKFLOW_EDITOR_LABELS.onFail}
        </label>
        <WorkflowVariableValue
          value={subWorkflowOnFail}
          label={SUB_WORKFLOW_EDITOR_LABELS.onFail}
          onClear={() => setSubWorkflowOnFail(CONDITION_ACTIONS.STOP_WORKFLOW)}
          disabled={disabled}
        >
          <CustomSelect
            id={SUB_WORKFLOW_EDITOR_CONTROL_IDS.onFail}
            value={subWorkflowOnFail}
            onChange={setSubWorkflowOnFail}
            options={ON_FAIL_OPTIONS}
            disabled={disabled}
            schemaPath={ON_FAIL_SCHEMA_PATH}
          />
        </WorkflowVariableValue>
      </div>
      {colorField}
      {subWorkflowInline === null && workflowFilePickerModal}
      <InlineCopyConfirmModal />
      {extractOpen && <InlineExtractModal />}
    </div>
  );
};
