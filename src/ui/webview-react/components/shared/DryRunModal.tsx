import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getHarnessDisplayName,
  MESSAGE_TYPES,
  PREVIEW_MUTATION_SCOPES,
  PREVIEW_SCOPES,
  PREVIEW_RAIL_SELECTIONS,
  PREVIEW_STATUSES,
  PREVIEW_PROMPT_CATEGORIES,
  PREVIEW_PROMPT_CATEGORY_LABELS,
  PREVIEW_TRUNCATION_REASON_COPY,
  PREVIEW_TRUNCATION_REASONS,
  WORKTREE_CONFIG_ORIGINS,
  WORKTREE_MODES,
  SANDBOX_UI_LABELS,
  EFFECTIVE_SANDBOX_KINDS,
  effectiveSandboxLabel,
  formatSubWorkflowRunsLabel,
  STEP_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  INLINE_WORKFLOW_CARD_TEXT,
  STEP_KEY_FORMAT,
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_ICON,
  TEST_RUN_PLACEMENT_KINDS,
} from "@root/types/DashboardConstants";
import { SUB_WORKFLOW_SOURCE_KINDS } from "@root/types/SubWorkflowTypes";
import type {
  CompatibilityDiagnostic,
  CompatibilityDiagnosticSeverity,
} from "@root/types/CompatibilityTypes";
import { WORKTREE_MODE_OPTIONS_META } from "@root/types/SchemaUiMetadata";
import type {
  CategorizedPromptPreview,
  CategorizedPromptSectionPreview,
  CommandPreview,
  ConditionDefinitionPreview,
  StepExecutionPreview,
  InlineChildPreview,
  TestRunPlacementPreview,
  SubstitutedFieldPreview,
  UnfinishedStepPreview,
  VariableSubstitutionBlockerPreview,
  WorkflowExecutionPreview,
  WorkspaceMutationPreview,
  WorktreeExecutionPreview,
} from "@root/types/ExecutionPreviewTypes";
import { previewStepRunsHarness } from "@root/types/ExecutionPreviewTypes";
import type { ExecutionPreviewScope } from "@root/types/WebviewMessageTypes";
import type { PortabilityReport } from "@root/types/PortabilityReport";
import {
  COMMAND_DISPLAY_SHELL_LABELS,
  renderCommandForDisplay,
  type CommandDisplayShell,
} from "@root/types/CommandDisplayFormatter";
import { sendMessage } from "@messaging/sendMessage";
import { isStandalone } from "@hooks/useVsCodeApi";
import {
  useIsViewingInlineProjection,
  useIsInlineProjectionReadOnly,
} from "@hooks/useIsViewingInlineProjection";
import { useWorkflowStore } from "@store/workflowStore";
import { openInlineWorkflowStep } from "@utils/inlineWrapperEditor";
import { hasStarted } from "@root/utils/StepStatusDerivation";
import { useElementNarrow } from "@hooks/useElementNarrow";
import { useCompatibilityDiagnostics } from "@hooks/useCompatibilityDiagnostics";
import {
  sameScope,
  useExecutionPreviewStore,
} from "@store/executionPreviewStore";
import { getExecutionPreviewEditorSnapshot } from "@utils/executionPreview";
import { downloadTextFile } from "@utils/download";
import {
  buildStepTimeline,
  STEP_TIMELINE_ENTRY_KINDS,
  type StepTimelineEntry,
} from "@utils/dryRunTimeline";
import {
  buildCollapsedOutputPreview,
  DEFAULT_COLLAPSED_OUTPUT_MAX_LINES,
  formatCollapsedOutputToggleLabel,
  MAX_COLLAPSED_OUTPUT_MAX_CHARS,
} from "@utils/outputTruncation";
import { formatMagnitude } from "@utils/number";
import { getStepKindIconClass } from "@utils/status";
import { CustomSelect, type SelectOption } from "./CustomSelect";
import { HarnessIcon } from "./HarnessIcon";
import { Modal } from "./Modal";
import { PortabilityReportSection } from "./PortabilityReportSection";
import { SegmentedTabBar, type SegmentedTab } from "./SegmentedTabBar";
import { getPermissionModeBadge, type TabIconOverride } from "./tabBadgeUtils";
import { Icon } from "./Icon";
import { formatParallelStepsLabel } from "@root/utils/FinalStepLabels";

const DRY_RUN_TABS = {
  SUMMARY: "summary",
  PAYLOAD: "payload",
  COMMAND: "command",
  CONDITIONS: "conditions",
} as const;

type DryRunTab = (typeof DRY_RUN_TABS)[keyof typeof DRY_RUN_TABS];
type RailSelection = typeof PREVIEW_RAIL_SELECTIONS.OVERVIEW | number;

const DRY_RUN_TAB_DEFINITIONS = [
  { id: DRY_RUN_TABS.SUMMARY, label: "Summary", codicon: "map-vertical" },
  { id: DRY_RUN_TABS.COMMAND, label: "Command", codicon: "terminal" },
  { id: DRY_RUN_TABS.PAYLOAD, label: "Payload", codicon: "file-code" },
  {
    id: DRY_RUN_TABS.CONDITIONS,
    label: "Conditions",
    codicon: "coverage",
  },
] satisfies readonly SegmentedTab<DryRunTab>[];

const DIAGNOSTIC_SEVERITY_RANK: Record<
  CompatibilityDiagnosticSeverity,
  number
> = {
  info: 1,
  warning: 2,
  error: 3,
};

const DIAGNOSTIC_SEVERITY_STYLE: Record<
  CompatibilityDiagnosticSeverity,
  { icon: string; text: string; dot: string }
> = {
  info: { icon: "info", text: "text-description-fg", dot: "bg-description-fg" },
  warning: { icon: "warning", text: "text-warning-fg", dot: "bg-warning-fg" },
  error: { icon: "error", text: "text-error-fg", dot: "bg-error-fg" },
};

export interface DryRunModalProps {
  scope: ExecutionPreviewScope;
}

function getWorstSeverity(
  diagnostics: readonly CompatibilityDiagnostic[]
): CompatibilityDiagnosticSeverity | undefined {
  return diagnostics.reduce<CompatibilityDiagnosticSeverity | undefined>(
    (worst, diagnostic) => {
      if (
        !worst ||
        DIAGNOSTIC_SEVERITY_RANK[diagnostic.severity] >
          DIAGNOSTIC_SEVERITY_RANK[worst]
      ) {
        return diagnostic.severity;
      }
      return worst;
    },
    undefined
  );
}

/** The path a file-referenced workflow step runs, when `step` is one. */
function getFileSubWorkflowPath(
  step: StepExecutionPreview
): string | undefined {
  return step.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.FILE
    ? step.subWorkflow.workflowPath
    : undefined;
}

/** The child's own worktree, for an inline workflow step that has one. */
function getInlineSubWorkflowWorktree(
  step: StepExecutionPreview
): WorktreeExecutionPreview | undefined {
  return step.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.INLINE
    ? step.subWorkflow.worktree
    : undefined;
}

function nestedPreview(
  step: StepExecutionPreview
): InlineChildPreview | undefined {
  return step.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.INLINE
    ? step.subWorkflow.nested
    : undefined;
}

function stepLabel(step: StepExecutionPreview): string {
  const workflowPath = getFileSubWorkflowPath(step);
  return (
    (nestedPreview(step)
      ? `${SUB_WORKFLOW_DASHBOARD_LABELS.previewRuns} ${nestedPreview(step)!.summary}`
      : undefined) ||
    step.stepName?.trim() ||
    (workflowPath !== undefined
      ? formatSubWorkflowRunsLabel(workflowPath)
      : `${step.type} step`)
  );
}

/**
 * The harness a step runs on, or its script/workflow kind icon.
 */
function StepKindIcon({
  step,
  size,
}: {
  step: StepExecutionPreview;
  size: number;
}): React.ReactElement {
  return !previewStepRunsHarness(step) ? (
    <Icon
      name={getStepKindIconClass(step.type)}
      className="shrink-0 text-description-fg"
      title={stepKindDescription(step)}
    />
  ) : (
    <HarnessIcon harnessId={step.resolvedProperties.harnessId} size={size} />
  );
}

function stepKindDescription(step: StepExecutionPreview): string {
  switch (step.type) {
    case STEP_TYPES.PROMPT:
      return getHarnessDisplayName(step.resolvedProperties.harnessId);
    case STEP_TYPES.SCRIPT:
      return "Script";
    case STEP_TYPES.WORKFLOW:
      return SUB_WORKFLOW_DASHBOARD_LABELS.workflow;
  }
}

function stepForScope(
  preview: WorkflowExecutionPreview,
  scope: ExecutionPreviewScope
): StepExecutionPreview | undefined {
  if (scope.kind !== PREVIEW_SCOPES.STEP) return undefined;
  return preview.steps.find((step) => step.stepIndex === scope.stepIndex);
}

function formatCount(value: number): string {
  return value.toLocaleString();
}

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function getTokenContribution(step: StepExecutionPreview): number {
  return (
    step.prompt?.sections.reduce(
      (total, section) => total + (section.tokenEstimate ?? 0),
      0
    ) ?? 0
  );
}

function DiagnosticList({
  diagnostics,
}: {
  diagnostics: readonly CompatibilityDiagnostic[];
}): React.ReactElement | null {
  if (diagnostics.length === 0) return null;

  return (
    <div className="flex flex-col gap-2" role="list" aria-label="Diagnostics">
      {diagnostics.map((diagnostic, index) => {
        const style = DIAGNOSTIC_SEVERITY_STYLE[diagnostic.severity];
        return (
          <div
            key={`${diagnostic.code}-${diagnostic.propertyPointer ?? ""}-${index}`}
            className={`flex items-start gap-2 rounded-sm border border-panel-border px-3 py-2 text-xs ${style.text}`}
            role="listitem"
          >
            <Icon name={style.icon} className="mt-px shrink-0" />
            <div className="min-w-0">
              <div>{diagnostic.message}</div>
              {diagnostic.remediation && (
                <div className="mt-1 text-description-fg">
                  {diagnostic.remediation}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function DefinitionList({
  entries,
}: {
  entries: readonly [string, React.ReactNode][];
}): React.ReactElement {
  return (
    <dl className="grid grid-cols-[minmax(7rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
      {entries.map(([label, value]) => (
        <React.Fragment key={label}>
          <dt className="text-description-fg">{label}</dt>
          <dd className="min-w-0 wrap-break-word text-editor-fg">{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/** `value`, followed by the placeholder it was substituted from, if any. */
function SubstitutedValue({
  value,
  path,
  substitutions,
}: {
  value: React.ReactNode;
  path: string;
  substitutions: readonly SubstitutedFieldPreview[] | undefined;
}): React.ReactElement {
  const field = substitutions?.find((candidate) => candidate.path === path);
  return (
    <>
      {value}
      {field && (
        <span
          className="ml-2 font-mono text-description-fg"
          title={`Substituted from ${field.authored}`}
        >
          ← {field.authored}
        </span>
      )}
    </>
  );
}

/** Every substituted field of a workflow or step, as `path: authored → value`. */
function SubstitutionList({
  title,
  substitutions,
}: {
  title: string;
  substitutions: readonly SubstitutedFieldPreview[] | undefined;
}): React.ReactElement | null {
  if (!substitutions || substitutions.length === 0) return null;
  return (
    <section>
      <h3 className="mb-3 text-sm font-semibold text-foreground">{title}</h3>
      <DefinitionList
        entries={substitutions.map((field) => [
          field.path,
          <span className="wrap-break-word">
            <code className="bg-code-block">{field.authored}</code>
            <span aria-hidden="true"> → </span>
            <span className="sr-only"> becomes </span>
            <code className="bg-code-block">{field.value}</code>
          </span>,
        ])}
      />
    </section>
  );
}

/**
 * Substitutions a run would reject. Shown on every view: a blocked step has
 * no step preview of its own, and a run-start blocker blocks them all.
 */
function SubstitutionBlockers({
  blockers,
}: {
  blockers: readonly VariableSubstitutionBlockerPreview[] | undefined;
}): React.ReactElement | null {
  if (!blockers || blockers.length === 0) return null;
  return (
    <div
      className="flex shrink-0 flex-col gap-1 border-b border-error-fg/40 bg-severity-error-bg px-4 py-2 text-xs text-error-fg"
      role="alert"
      aria-label="Variable substitution blockers"
    >
      {blockers.map((blocker) => (
        <div
          key={`${blocker.stepIndex ?? "run"}:${blocker.message}`}
          className="flex items-start gap-2"
        >
          <Icon name="error" className="mt-px shrink-0" />
          <span className="min-w-0 wrap-break-word">
            {blocker.stepIndex === undefined
              ? "Run start blocked: "
              : `Step ${blocker.stepIndex + 1} blocked: `}
            {blocker.message}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Enabled steps with no text: a run refuses to start while any is pending. */
function UnfinishedSteps({
  steps,
}: {
  steps: readonly UnfinishedStepPreview[] | undefined;
}): React.ReactElement | null {
  if (!steps || steps.length === 0) return null;
  return (
    <div
      className="flex shrink-0 flex-col gap-1 border-b border-warning-fg/40 bg-severity-warning-bg px-4 py-2 text-xs text-warning-fg"
      role="alert"
      aria-label="Unfinished steps"
    >
      {steps.map((step) => (
        <div
          key={`${step.stepIndex ?? "final"}:${step.message}`}
          className="flex items-start gap-2"
        >
          <Icon name="warning" className="mt-px shrink-0" />
          <span className="min-w-0 wrap-break-word">{step.message}</span>
        </div>
      ))}
    </div>
  );
}

const WORKTREE_MODE_LABEL: Record<string, string> = Object.fromEntries(
  Object.values(WORKTREE_MODE_OPTIONS_META).map((option) => [
    option.value,
    option.label,
  ])
);

function WorktreeSummary({
  worktree,
  substitutions,
}: {
  worktree: WorktreeExecutionPreview;
  substitutions: readonly SubstitutedFieldPreview[] | undefined;
}): React.ReactElement {
  const prefix =
    worktree.origin === WORKTREE_CONFIG_ORIGINS.AUTHORED
      ? "worktree"
      : "defaults.worktree";
  const substituted = (value: React.ReactNode, field: string) => (
    <SubstitutedValue
      value={value}
      path={`${prefix}.${field}`}
      substitutions={substitutions}
    />
  );
  const entries: [string, React.ReactNode][] = [
    ["Mode", WORKTREE_MODE_LABEL[worktree.mode] ?? worktree.mode],
    [
      "Source",
      worktree.origin === WORKTREE_CONFIG_ORIGINS.AUTHORED
        ? "Workflow"
        : "Default setting",
    ],
    ...(worktree.branch
      ? ([["Branch", substituted(worktree.branch, "branch")]] as [
          string,
          React.ReactNode,
        ][])
      : []),
    ...(worktree.directory
      ? ([["Directory", substituted(worktree.directory, "directory")]] as [
          string,
          React.ReactNode,
        ][])
      : []),
    ...(worktree.base
      ? ([["Base", substituted(worktree.base, "base")]] as [
          string,
          React.ReactNode,
        ][])
      : []),
    ...(worktree.setupCommand
      ? ([
          [
            "Setup command",
            substituted(
              <code className="break-all">{worktree.setupCommand}</code>,
              "setup"
            ),
          ],
        ] as [string, React.ReactNode][])
      : []),
    [
      "Working directory",
      worktree.plannedDirectory ? (
        <code className="break-all">{worktree.plannedDirectory}</code>
      ) : (
        "Not yet known"
      ),
    ],
  ];
  return (
    <section>
      <h3 className="mb-3 text-sm font-semibold text-foreground">Worktree</h3>
      <DefinitionList entries={entries} />
      {!worktree.eligible && (
        <div className="mt-2 flex items-start gap-1 rounded-sm border border-error-fg/40 bg-severity-error-bg px-3 py-2 text-xs text-error-fg">
          <Icon name="error" className="mt-px shrink-0" />
          <span>
            This run will not use a worktree
            {worktree.eligibilityReason
              ? `: ${worktree.eligibilityReason}`
              : "."}
          </span>
        </div>
      )}
      {worktree.eligible && worktree.plannedDirectoryNotice && (
        <div className="mt-2 flex items-start gap-1 text-xxs text-description-fg">
          <Icon name="info" className="mt-px shrink-0" />
          <span>{worktree.plannedDirectoryNotice}</span>
        </div>
      )}
      {worktree.eligible && worktree.switchBlocker && (
        <div className="mt-2 text-xs text-error-fg">
          {worktree.switchBlocker}
        </div>
      )}
      {worktree.eligible &&
        !worktree.switchBlocker &&
        worktree.directoryCurrentBranch &&
        worktree.directoryCurrentBranch !== worktree.branch && (
          <div className="mt-2 text-xs text-description-fg">
            Will switch from{" "}
            <code className="bg-code-block">
              {worktree.directoryCurrentBranch}
            </code>
          </div>
        )}
      {worktree.eligible &&
        !worktree.switchBlocker &&
        !worktree.directoryCurrentBranch &&
        worktree.directory &&
        !worktree.plannedDirectoryIsExact &&
        worktree.plannedDirectory && (
          <div className="mt-2 text-xs text-description-fg">
            Will create directory at{" "}
            <code className="bg-code-block break-all">
              {worktree.plannedDirectory}
            </code>
          </div>
        )}
    </section>
  );
}

/**
 * Where a Test run of the open inline workflow would execute (I11): a planned
 * fresh worktree (shown as any worktree is), the workspace checkout the test
 * must ask about, or a base that does not resolve.
 */
function TestRunPlacementSection({
  placement,
}: {
  placement: TestRunPlacementPreview;
}): React.ReactElement {
  const text = INLINE_PROJECTION_UI_TEXT;
  return (
    <div data-testid="dry-run-test-run-placement">
      <p className="mb-2 flex items-center gap-1 text-xs text-editor-fg">
        <Icon name={INLINE_TEST_RUN_ICON} className="shrink-0" />
        {text.TEST_RUN_PLACEMENT_TITLE}
      </p>
      {placement.kind === TEST_RUN_PLACEMENT_KINDS.ISOLATED ? (
        <WorktreeSummary
          worktree={placement.worktree}
          substitutions={undefined}
        />
      ) : (
        <div
          className={`flex items-start gap-1 rounded-sm border px-3 py-2 text-xs ${
            placement.kind === TEST_RUN_PLACEMENT_KINDS.UNRESOLVABLE
              ? "border-error-fg/40 bg-severity-error-bg text-error-fg"
              : "border-panel-border text-description-fg"
          }`}
          data-testid={`dry-run-test-run-placement-${placement.kind}`}
        >
          <Icon
            name={
              placement.kind === TEST_RUN_PLACEMENT_KINDS.UNRESOLVABLE
                ? "error"
                : "info"
            }
            className="mt-px shrink-0"
          />
          {placement.kind === TEST_RUN_PLACEMENT_KINDS.WORKSPACE ? (
            <span>
              {text.TEST_RUN_PLACEMENT_WORKSPACE_NOTE} {placement.why}.{" "}
              {text.TEST_RUN_PLACEMENT_WORKSPACE_CONFIRM}
            </span>
          ) : (
            <span>
              {text.TEST_RUN_PLACEMENT_UNRESOLVABLE_NOTE}{" "}
              <code className="break-all">{placement.base}</code>, which does
              not resolve ({placement.detail}).
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const TIMELINE_BLOCK_KINDS = {
  ENTRY: "entry",
  RUN_LOCAL_GROUP: "run-local-group",
} as const;

type TimelineBlock =
  | {
      kind: typeof TIMELINE_BLOCK_KINDS.ENTRY;
      entry: StepTimelineEntry;
      index: number;
    }
  | {
      kind: typeof TIMELINE_BLOCK_KINDS.RUN_LOCAL_GROUP;
      groupId: string;
      mutations: readonly WorkspaceMutationPreview[];
    };

function buildTimelineBlocks(
  entries: readonly StepTimelineEntry[]
): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let index = 0;

  while (index < entries.length) {
    const entry = entries[index];
    if (
      entry.kind === STEP_TIMELINE_ENTRY_KINDS.MUTATION &&
      entry.mutation.scope === PREVIEW_MUTATION_SCOPES.RUN_LOCAL
    ) {
      const mutations: WorkspaceMutationPreview[] = [];
      const groupStart = index;
      while (index < entries.length) {
        const groupedEntry = entries[index];
        if (
          groupedEntry.kind !== STEP_TIMELINE_ENTRY_KINDS.MUTATION ||
          groupedEntry.mutation.scope !== PREVIEW_MUTATION_SCOPES.RUN_LOCAL
        ) {
          break;
        }
        mutations.push(groupedEntry.mutation);
        index += 1;
      }
      blocks.push({
        kind: TIMELINE_BLOCK_KINDS.RUN_LOCAL_GROUP,
        groupId: `run-local-${groupStart}`,
        mutations,
      });
      continue;
    }

    blocks.push({ kind: TIMELINE_BLOCK_KINDS.ENTRY, entry, index });
    index += 1;
  }

  return blocks;
}

function formatPayloadFileCount(fileCount: number): string {
  return `${fileCount} ${fileCount === 1 ? "file" : "files"}`;
}

function TimelineEntryRow({
  entry,
  onNavigate,
}: {
  entry: StepTimelineEntry;
  onNavigate: (tab: DryRunTab) => void;
}): React.ReactElement {
  if (entry.kind === STEP_TIMELINE_ENTRY_KINDS.PAYLOAD) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-sm border border-panel-border px-3 py-2 text-xs">
        <div className="min-w-0 truncate text-editor-fg">
          <Icon name="file-code" className="mr-2 text-description-fg" />
          Payload — {formatPayloadFileCount(entry.fileCount)},{" "}
          {formatMagnitude(entry.totalByteCount)} bytes
        </div>
        <button
          type="button"
          className="shrink-0 text-link-fg hover:underline"
          onClick={() => onNavigate(DRY_RUN_TABS.PAYLOAD)}
        >
          View in Payload tab
        </button>
      </div>
    );
  }

  if (entry.kind === STEP_TIMELINE_ENTRY_KINDS.SUB_WORKFLOW) {
    return (
      <div className="flex items-center gap-3 rounded-sm border border-panel-border px-3 py-2 text-xs">
        <div className="min-w-0 truncate text-editor-fg">
          <Icon
            name={getStepKindIconClass(STEP_TYPES.WORKFLOW)}
            className="mr-2 text-description-fg"
          />
          {SUB_WORKFLOW_DASHBOARD_LABELS.previewRuns}{" "}
          <code>{entry.workflowPath}</code>
        </div>
      </div>
    );
  }

  if (entry.kind === STEP_TIMELINE_ENTRY_KINDS.COMMAND) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-sm border border-panel-border px-3 py-2 text-xs">
        <div className="min-w-0 truncate text-editor-fg">
          <Icon name="terminal" className="mr-2 text-description-fg" />
          Command — <code>{entry.executable}</code> · cwd:{" "}
          <code>{entry.cwd}</code>
        </div>
        <button
          type="button"
          className="shrink-0 text-link-fg hover:underline"
          onClick={() => onNavigate(DRY_RUN_TABS.COMMAND)}
        >
          View in Command tab
        </button>
      </div>
    );
  }

  const { mutation } = entry;
  const isShared = mutation.scope === PREVIEW_MUTATION_SCOPES.SHARED;
  return (
    <div
      className={`rounded-sm border px-3 py-2 text-xs ${
        isShared
          ? "border-warning-fg/40 bg-severity-warning-bg"
          : "border-panel-border"
      }`}
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        {mutation.path && (
          <code className="break-all text-editor-fg">{mutation.path}</code>
        )}
        <span className={isShared ? "text-warning-fg" : "text-description-fg"}>
          {mutation.operation}
        </span>
      </div>
      {isShared ? (
        <div className="mt-1 flex items-start gap-1 text-warning-fg">
          <Icon name="warning" className="mt-px shrink-0" />
          <span>{mutation.warning ?? "Workspace-wide side effect."}</span>
        </div>
      ) : (
        <div className="mt-1 text-description-fg">
          Internal — .ctrlyoke/temp, cleared after this run
        </div>
      )}
      {isShared && mutation.ownedKeys.length > 0 && (
        <div className="mt-1 text-description-fg">
          Merges into existing keys: {mutation.ownedKeys.join(", ")}
        </div>
      )}
    </div>
  );
}

function TimelineSection({
  entries,
  onNavigate,
}: {
  entries: readonly StepTimelineEntry[];
  onNavigate: (tab: DryRunTab) => void;
}): React.ReactElement {
  const blocks = useMemo(() => buildTimelineBlocks(entries), [entries]);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {}
  );

  if (blocks.length === 0) {
    return <p className="text-xs text-description-fg">No timeline entries.</p>;
  }

  return (
    <div className="flex flex-col gap-2">
      {blocks.map((block) => {
        if (block.kind === TIMELINE_BLOCK_KINDS.ENTRY) {
          return (
            <TimelineEntryRow
              key={`timeline-${block.index}`}
              entry={block.entry}
              onNavigate={onNavigate}
            />
          );
        }

        const expanded = expandedGroups[block.groupId] ?? false;
        if (expanded) {
          return (
            <div key={block.groupId} className="flex flex-col gap-2">
              {block.mutations.map((mutation, index) => (
                <TimelineEntryRow
                  key={`${block.groupId}-${mutation.path ?? "no-path"}-${mutation.operation}-${index}`}
                  entry={{ kind: STEP_TIMELINE_ENTRY_KINDS.MUTATION, mutation }}
                  onNavigate={onNavigate}
                />
              ))}
              <button
                type="button"
                className="self-start text-xxs text-link-fg hover:underline"
                aria-expanded="true"
                onClick={() =>
                  setExpandedGroups((current) => ({
                    ...current,
                    [block.groupId]: false,
                  }))
                }
              >
                Collapse internal changes
              </button>
            </div>
          );
        }

        return (
          <button
            key={block.groupId}
            type="button"
            className="flex items-center justify-between gap-3 rounded-sm border border-panel-border px-3 py-2 text-left text-xs text-description-fg hover:text-foreground"
            aria-expanded="false"
            onClick={() =>
              setExpandedGroups((current) => ({
                ...current,
                [block.groupId]: true,
              }))
            }
          >
            <span>
              {block.mutations.length} internal{" "}
              {block.mutations.length === 1 ? "change" : "changes"} —
              .ctrlyoke/temp, cleared after this run
            </span>
            <span aria-hidden="true">▸</span>
          </button>
        );
      })}
    </div>
  );
}

function StepTimelineHeading({
  step,
}: {
  step: StepExecutionPreview;
}): React.ReactElement {
  return (
    <div
      className="flex items-center gap-2 rounded-sm px-2 py-2 text-left text-xs text-description-fg"
      aria-label={`Step ${step.stepIndex + 1}: ${stepLabel(step)}`}
    >
      <span className="w-4 shrink-0 text-right text-xxs">
        {step.stepIndex + 1}
      </span>
      <StepKindIcon step={step} size={15} />
      <span className="min-w-0 flex-1 truncate">{stepLabel(step)}</span>
    </div>
  );
}

function OverviewPanel({
  preview,
  onNavigateToStepTab,
  portabilityReport,
  portabilityReportChecking,
}: {
  preview: WorkflowExecutionPreview;
  onNavigateToStepTab: (stepIndex: number, tab: DryRunTab) => void;
  portabilityReport: PortabilityReport | null;
  portabilityReportChecking: boolean;
}): React.ReactElement {
  const mutations = preview.steps.flatMap((step) => step.workspaceMutations);
  const stepsWithTimeline = preview.steps
    .map((step) => ({ step, entries: buildStepTimeline(step) }))
    .filter(({ step, entries }) => entries.length > 0 || nestedPreview(step));
  const renderedGroupIds = new Set<string>();
  return (
    <div className="flex flex-col gap-5 p-4">
      <div>
        <h3 className="mb-3 text-sm font-semibold text-foreground">
          Workflow summary
        </h3>
        <DefinitionList
          entries={[
            ["Steps", formatCount(preview.workflow.stepCount)],
            ["Payload bytes", formatMagnitude(preview.workflow.totalByteCount)],
            [
              "Token estimate",
              formatMagnitude(preview.workflow.totalTokenEstimate),
            ],
            ["Workspace mutations", formatCount(mutations.length)],
            ["Harnesses", preview.workflow.harnessIds.join(", ") || "None"],
            ...(preview.workflow.sourcePath
              ? [
                  ["Source path", preview.workflow.sourcePath] as [
                    string,
                    React.ReactNode,
                  ],
                ]
              : []),
          ]}
        />
      </div>

      {preview.worktree && (
        <WorktreeSummary
          worktree={preview.worktree}
          substitutions={preview.substitutions}
        />
      )}

      {preview.testRunPlacement && (
        <TestRunPlacementSection placement={preview.testRunPlacement} />
      )}

      <SubstitutionList
        title="Substituted workflow fields"
        substitutions={preview.substitutions}
      />

      <section>
        <h3 className="mb-3 text-sm font-semibold text-foreground">
          Workflow diagnostics
        </h3>
        {preview.diagnostics.length > 0 ? (
          <DiagnosticList diagnostics={preview.diagnostics} />
        ) : (
          <p className="text-xs text-description-fg">
            No workflow diagnostics.
          </p>
        )}
      </section>

      <section>
        <h3 className="mb-3 text-sm font-semibold text-foreground">
          Workflow timeline
        </h3>
        <div className="flex flex-col gap-3">
          {stepsWithTimeline.flatMap(({ step, entries }) => {
            const group = step.parallelGroupId
              ? preview.parallelGroups.find(
                  (candidate) => candidate.id === step.parallelGroupId
                )
              : undefined;
            if (!group) {
              return [
                <section key={step.stepIndex} className="flex flex-col gap-2">
                  {!nestedPreview(step) && <StepTimelineHeading step={step} />}
                  {nestedPreview(step) ? (
                    <NestedWorkflowPreview
                      nested={nestedPreview(step)!}
                      worktree={
                        getInlineSubWorkflowWorktree(step) ?? preview.worktree
                      }
                    />
                  ) : (
                    <TimelineSection
                      entries={entries}
                      onNavigate={(tab) =>
                        onNavigateToStepTab(step.stepIndex, tab)
                      }
                    />
                  )}
                </section>,
              ];
            }
            if (renderedGroupIds.has(group.id)) return [];
            renderedGroupIds.add(group.id);
            const groupPreflight = preview.parallelGroupPreflights.find(
              (candidate) => candidate.parallelGroupId === group.id
            );
            const effectiveWidth = groupPreflight?.effectiveWidth ?? 1;
            const executableMemberCount =
              groupPreflight?.executableMemberCount ??
              group.endIndex - group.startIndex + 1;
            const members = stepsWithTimeline.filter(
              (candidate) => candidate.step.parallelGroupId === group.id
            );
            const executionSummary =
              effectiveWidth <= 1
                ? "runs sequentially"
                : `${Math.min(executableMemberCount, effectiveWidth)} of ${executableMemberCount} will run concurrently (width ${effectiveWidth})`;
            return [
              <section
                key={group.id}
                className="flex flex-col gap-2 rounded-sm border border-panel-border p-2"
                aria-label={formatParallelStepsLabel(group)}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-foreground">
                    {formatParallelStepsLabel(group)}
                  </span>
                  <span className="text-description-fg">
                    failFast: {String(group.failFast)} · {executionSummary}
                  </span>
                </div>
                {members.map((member) => (
                  <div
                    key={member.step.stepIndex}
                    className="flex flex-col gap-2 border-l border-panel-border pl-2"
                  >
                    {!nestedPreview(member.step) && (
                      <StepTimelineHeading step={member.step} />
                    )}
                    {nestedPreview(member.step) ? (
                      <NestedWorkflowPreview
                        nested={nestedPreview(member.step)!}
                        worktree={
                          getInlineSubWorkflowWorktree(member.step) ??
                          preview.worktree
                        }
                      />
                    ) : (
                      <TimelineSection
                        entries={member.entries}
                        onNavigate={(tab) =>
                          onNavigateToStepTab(member.step.stepIndex, tab)
                        }
                      />
                    )}
                  </div>
                ))}
              </section>,
            ];
          })}
        </div>
      </section>

      <PortabilityReportSection
        report={portabilityReport}
        isChecking={portabilityReportChecking}
      />
    </div>
  );
}

function SummaryPanel({
  step,
  testRunPlacement,
  onNavigate,
}: {
  step: StepExecutionPreview;
  testRunPlacement: TestRunPlacementPreview | undefined;
  onNavigate: (tab: DryRunTab) => void;
}): React.ReactElement {
  const properties = step.resolvedProperties;
  const showsHarness = previewStepRunsHarness(step);
  const permissionMode = properties.permissions.mode ?? "none";
  const substituted = (value: React.ReactNode, path: string) => (
    <SubstitutedValue
      value={value}
      path={path}
      substitutions={step.substitutions}
    />
  );
  const harnessEntries: [string, React.ReactNode][] = [
    [
      "Harness",
      substituted(getHarnessDisplayName(properties.harnessId), "harness"),
    ],
    ["Harness version", properties.harnessVersion ?? "Not reported"],
    ["Model", substituted(properties.model ?? "Default", "model")],
    [
      "Execution mode",
      substituted(properties.executionMode ?? "Default", "executionMode"),
    ],
    ["Continuation", properties.continuationMode ?? "Default"],
    ["Session", properties.session.present ? "Present" : "Not present"],
    ["Permission mode", permissionMode],
  ];
  return (
    <div className="flex flex-col gap-5 p-4">
      <section>
        <h3 className="mb-3 text-sm font-semibold text-foreground">
          Resolved execution
        </h3>
        <DefinitionList
          entries={[
            ...(showsHarness ? harnessEntries : []),
            [
              SANDBOX_UI_LABELS.FIELD,
              effectiveSandboxLabel(
                step.sandbox?.kind ?? EFFECTIVE_SANDBOX_KINDS.HARNESS,
                step.sandbox?.detail
              ),
            ],
            [
              "Granted secrets",
              properties.secrets && properties.secrets.length > 0
                ? properties.secrets
                    .map((name) => `${name} [REDACTED]`)
                    .join(", ")
                : "None",
            ],
            ["MCP servers", properties.mcpServerIds.join(", ") || "None"],
            ["Token contribution", formatMagnitude(getTokenContribution(step))],
          ]}
        />
      </section>

      {step.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.INLINE && (
        <InlineChildRunSection
          childName={step.subWorkflow.childName}
          worktree={step.subWorkflow.worktree}
          note={step.subWorkflow.note}
        />
      )}

      {testRunPlacement && (
        <TestRunPlacementSection placement={testRunPlacement} />
      )}

      <SubstitutionList
        title="Substituted fields"
        substitutions={step.substitutions}
      />

      <section>
        <h3 className="mb-3 text-sm font-semibold text-foreground">
          Diagnostics
        </h3>
        {step.diagnostics.length > 0 ? (
          <DiagnosticList diagnostics={step.diagnostics} />
        ) : (
          <p className="text-xs text-description-fg">No step diagnostics.</p>
        )}
      </section>

      <section>
        <h3 className="mb-3 text-sm font-semibold text-foreground">Timeline</h3>
        <TimelineSection
          entries={buildStepTimeline(step)}
          onNavigate={onNavigate}
        />
      </section>
    </div>
  );
}

/** An inline workflow step's child run: its name and own worktree. */
function InlineChildRunSection({
  childName,
  worktree,
  note,
}: {
  childName: string;
  worktree: WorktreeExecutionPreview | undefined;
  note: string | undefined;
}): React.ReactElement {
  return (
    <section data-testid="dry-run-inline-child">
      <h3 className="mb-3 text-sm font-semibold text-foreground">
        {SUB_WORKFLOW_DASHBOARD_LABELS.previewChildRun}
      </h3>
      <DefinitionList entries={[["Name", childName]]} />
      <p className="mt-2 text-xs text-description-fg">
        {SUB_WORKFLOW_DASHBOARD_LABELS.previewInlineNote}
      </p>
      {note && <p className="mt-2 text-xs text-description-fg">{note}</p>}
      {worktree && (
        <div className="mt-4">
          <p className="mb-2 flex items-center gap-1 text-xs text-editor-fg">
            <Icon name="worktree-compact" className="shrink-0" />
            {SUB_WORKFLOW_DASHBOARD_LABELS.worktreeTitle}
          </p>
          <WorktreeSummary worktree={worktree} substitutions={undefined} />
        </div>
      )}
    </section>
  );
}

/** The whole preview of a file-referenced workflow step: the file it runs. */
function FileSubWorkflowPanel({
  step,
  workflowPath,
}: {
  step: StepExecutionPreview;
  workflowPath: string;
}): React.ReactElement {
  return (
    <div className="flex flex-col gap-5 p-4" data-testid="dry-run-file-child">
      <section>
        <p className="flex items-center gap-2 text-sm text-editor-fg">
          <Icon
            name={getStepKindIconClass(STEP_TYPES.WORKFLOW)}
            className="shrink-0 text-description-fg"
          />
          <span className="min-w-0 break-all">
            {SUB_WORKFLOW_DASHBOARD_LABELS.previewRuns}{" "}
            <code>{workflowPath}</code>
          </span>
        </p>
        <p className="mt-2 text-xs text-description-fg">
          {SUB_WORKFLOW_DASHBOARD_LABELS.previewFileNote}
        </p>
      </section>
      <section>
        <h3 className="mb-3 text-sm font-semibold text-foreground">
          Diagnostics
        </h3>
        {step.diagnostics.length > 0 ? (
          <DiagnosticList diagnostics={step.diagnostics} />
        ) : (
          <p className="text-xs text-description-fg">No step diagnostics.</p>
        )}
      </section>
    </div>
  );
}

function truncationReasonLabel(
  reason: CategorizedPromptSectionPreview["truncationReason"]
): string | undefined {
  return reason ? PREVIEW_TRUNCATION_REASON_COPY[reason] : undefined;
}

function isNeutralTruncationReason(
  reason: CategorizedPromptSectionPreview["truncationReason"]
): boolean {
  return (
    reason === PREVIEW_TRUNCATION_REASONS.REFERENCE ||
    reason === PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE
  );
}

function getPathBasename(path: string): string {
  const segments = path.split(/[\\/]/);
  return segments[segments.length - 1] || path;
}

function FileReferenceSection({
  section,
}: {
  section: CategorizedPromptSectionPreview;
}): React.ReactElement {
  const path = section.path ?? section.providerReference ?? "";
  const basename = section.path ? getPathBasename(section.path) : path;

  return (
    <section className="rounded-sm border border-panel-border">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-panel-border px-3 py-2">
        <div className="min-w-0 text-xs font-semibold text-foreground">
          {
            PREVIEW_PROMPT_CATEGORY_LABELS[
              PREVIEW_PROMPT_CATEGORIES.FILE_REFERENCE
            ]
          }{" "}
          {basename}
        </div>
        <div className="text-xxs text-description-fg">
          {formatMagnitude(section.byteCount)} bytes
          {section.tokenEstimate != null &&
            ` · ${formatMagnitude(section.tokenEstimate)} tokens`}
        </div>
      </div>
      <div className="flex flex-col gap-2 px-3 py-2">
        {section.path && (
          <div className="break-all text-xxs text-description-fg">
            {section.path}
          </div>
        )}
        <p className="text-xxs text-description-fg" role="note">
          {PREVIEW_TRUNCATION_REASON_COPY[PREVIEW_TRUNCATION_REASONS.REFERENCE]}
        </p>
      </div>
    </section>
  );
}

function PayloadSection({
  section,
  expanded,
  onToggle,
}: {
  section: CategorizedPromptSectionPreview;
  expanded: boolean;
  onToggle: () => void;
}): React.ReactElement {
  if (section.category === PREVIEW_PROMPT_CATEGORIES.FILE_REFERENCE) {
    return <FileReferenceSection section={section} />;
  }

  const body = section.body ?? "";
  const collapsed = buildCollapsedOutputPreview(body, {
    expanded,
    maxLines: DEFAULT_COLLAPSED_OUTPUT_MAX_LINES,
    maxChars: MAX_COLLAPSED_OUTPUT_MAX_CHARS,
  });
  const reason = truncationReasonLabel(section.truncationReason);
  return (
    <section className="rounded-sm border border-panel-border">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-panel-border px-3 py-2">
        <div className="min-w-0 text-xs font-semibold text-foreground">
          {PREVIEW_PROMPT_CATEGORY_LABELS[section.category]} · chunk{" "}
          {section.chunkIndex + 1}
        </div>
        <div className="text-xxs text-description-fg">
          {formatMagnitude(section.byteCount)} bytes
          {section.tokenEstimate != null &&
            ` · ${formatMagnitude(section.tokenEstimate)} tokens`}
        </div>
      </div>
      <div className="flex flex-col gap-2 px-3 py-2">
        {(section.path || section.providerReference) && (
          <div className="break-all text-xxs text-description-fg">
            {section.path ?? section.providerReference}
          </div>
        )}
        {reason && (
          <div
            className={`flex items-start gap-1 text-xxs ${
              isNeutralTruncationReason(section.truncationReason)
                ? "text-description-fg"
                : "text-warning-fg"
            }`}
            role="note"
          >
            {!isNeutralTruncationReason(section.truncationReason) && (
              <Icon name="warning" className="mt-px shrink-0" />
            )}
            <span>{reason}</span>
          </div>
        )}
        {body ? (
          <>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap wrap-break-word rounded-sm bg-input-bg p-2 font-mono text-xxs leading-relaxed text-editor-fg">
              {collapsed.visibleText}
            </pre>
            <button
              type="button"
              className="self-start text-xxs text-link-fg hover:underline"
              onClick={onToggle}
            >
              {formatCollapsedOutputToggleLabel(collapsed, expanded)}
            </button>
          </>
        ) : (
          <p className="text-xs text-description-fg">
            No inline body in this preview.
          </p>
        )}
      </div>
    </section>
  );
}

/** Reconstructs the categorized payload as one plain-text document, in
 * delivery order, for pasting into a harness ctrlyoke does not natively
 * support. File references render as their provider-formatted marker (never
 * their content — Tier 1 never embeds file bytes); a section with no body
 * (Tier 2/3 content cut by a size or budget cap) renders a placeholder
 * naming why, so an omission is never silently invisible in the copy. */
function buildExpandedPayloadText(prompt: CategorizedPromptPreview): string {
  return prompt.sections
    .map((section) => {
      if (section.category === PREVIEW_PROMPT_CATEGORIES.FILE_REFERENCE) {
        return section.providerReference ?? section.path ?? "";
      }
      if (section.body) return section.body;
      const reason = truncationReasonLabel(section.truncationReason);
      return `[${PREVIEW_PROMPT_CATEGORY_LABELS[section.category]} omitted${reason ? `: ${reason}` : ""}]`;
    })
    .join("\n\n");
}

function PayloadPanel({
  step,
  expandedChunks,
  onToggleChunk,
}: {
  step: StepExecutionPreview;
  expandedChunks: Readonly<Record<string, boolean>>;
  onToggleChunk: (chunkIndex: number) => void;
}): React.ReactElement {
  const sections = step.prompt?.sections ?? [];
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">
          Categorized payload
        </h3>
        {step.prompt && (
          <span className="text-xxs text-description-fg">
            {formatMagnitude(step.prompt.includedBodyByteCount)} of{" "}
            {formatMagnitude(step.prompt.totalByteCount)} body bytes shown
          </span>
        )}
      </div>
      {sections.length > 0 ? (
        sections.map((section) => (
          <PayloadSection
            key={`${section.chunkIndex}-${section.category}`}
            section={section}
            expanded={
              expandedChunks[`${step.stepIndex}:${section.chunkIndex}`] ?? false
            }
            onToggle={() => onToggleChunk(section.chunkIndex)}
          />
        ))
      ) : (
        <p className="text-xs text-description-fg">
          This step has no categorized payload.
        </p>
      )}
    </div>
  );
}

/** On the default shell, return the DTO's own `displayCommand` byte-for-byte
 * (the snapshot rule: the plan renders what it was given). Only a shell the
 * user explicitly toggled to is recomputed from `args`. */
function resolveCommandDisplayText(
  command: CommandPreview,
  shell: CommandDisplayShell
): string {
  if (shell === command.displayShell) return command.displayCommand;
  return renderCommandForDisplay(command.executable, command.args, shell, {
    requiresShellVerbatimArgs: command.requiresShellVerbatimArgs,
  });
}

function summarizeCommandDisplayText(displayText: string): string {
  const firstNewline = displayText.search(/\r?\n/);
  return firstNewline === -1
    ? displayText
    : `${displayText.slice(0, firstNewline)} …`;
}

/** Windows commands can be rendered for either terminal; POSIX ones and the
 * rare `.cmd`/`.bat` verbatim fallback have exactly one valid rendering. */
function canToggleCommandShell(command: CommandPreview): boolean {
  return command.displayShell !== "posix" && !command.requiresShellVerbatimArgs;
}

const WINDOWS_COMMAND_DISPLAY_SHELLS = ["powershell", "cmd"] as const;

function CommandPanel({
  step,
  worktree,
  selectedShell,
  onSelectShell,
}: {
  step: StepExecutionPreview;
  worktree: WorktreeExecutionPreview | undefined;
  selectedShell: CommandDisplayShell | undefined;
  onSelectShell: (shell: CommandDisplayShell) => void;
}): React.ReactElement {
  const command = step.command;
  if (!command) {
    return (
      <p className="p-4 text-xs text-description-fg">
        This step has no command.
      </p>
    );
  }
  const activeShell = selectedShell ?? command.displayShell;
  const displayText = resolveCommandDisplayText(command, activeShell);
  const summarizedDisplayText = summarizeCommandDisplayText(displayText);

  return (
    <div className="flex flex-col gap-5 p-4">
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            Command{" "}
            <span className="font-normal text-description-fg">
              ({COMMAND_DISPLAY_SHELL_LABELS[activeShell]})
            </span>
          </h3>
          {canToggleCommandShell(command) && (
            <div className="inline-flex overflow-hidden rounded-sm border border-panel-border text-xxs">
              {WINDOWS_COMMAND_DISPLAY_SHELLS.map((shell) => (
                <button
                  key={shell}
                  type="button"
                  aria-pressed={activeShell === shell}
                  className={`px-2 py-1 transition-colors ${
                    activeShell === shell
                      ? "bg-btn-bg text-btn-fg"
                      : "text-description-fg hover:text-foreground"
                  }`}
                  onClick={() => onSelectShell(shell)}
                >
                  {COMMAND_DISPLAY_SHELL_LABELS[shell]}
                </button>
              ))}
            </div>
          )}
        </div>
        <pre
          className="overflow-auto whitespace-pre-wrap wrap-break-word rounded-sm bg-input-bg p-3 font-mono text-xs text-editor-fg"
          title={displayText}
        >
          {summarizedDisplayText}
        </pre>
        {command.requiresShellVerbatimArgs && (
          <p className="mt-2 text-xxs text-description-fg">
            This launcher requires cmd.exe; no other shell rendering is
            available.
          </p>
        )}
        {command.promptOnStdin && (
          <p className="mt-2 text-xxs text-description-fg">
            This harness reads the prompt from stdin, so it is not part of the
            command.
          </p>
        )}
      </section>
      <DefinitionList
        entries={[
          ["Executable", command.executable],
          ["Working directory", command.cwd],
          ["Arguments", command.args.join(" ") || "None"],
          ["Environment keys", command.environmentKeys.join(", ") || "None"],
          [
            "Native permission arguments",
            step.permissionApplication?.nativeArguments.join(" ") || "None",
          ],
        ]}
      />
      {worktree?.eligible && worktree.mode === WORKTREE_MODES.MANAGED && (
        <div className="flex items-start gap-1 text-xxs text-description-fg">
          <Icon name="info" className="mt-px shrink-0" />
          <span>
            This step actually runs inside a managed worktree, not the directory
            shown above — its exact path is assigned when this workflow runs.
            See Worktree in the Overview tab for details.
          </span>
        </div>
      )}
      {worktree?.eligible &&
        worktree.mode === WORKTREE_MODES.NAMED &&
        !worktree.plannedDirectoryIsExact && (
          <div className="flex items-start gap-1 text-xxs text-description-fg">
            <Icon name="info" className="mt-px shrink-0" />
            <span>
              The working directory above is a best-effort guess for this named
              worktree. See Worktree in the Overview tab for details.
            </span>
          </div>
        )}
    </div>
  );
}

function ConditionList({
  title,
  conditions,
}: {
  title: string;
  conditions: readonly ConditionDefinitionPreview[];
}): React.ReactElement {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-foreground">{title}</h3>
      {conditions.length === 0 ? (
        <p className="text-xs text-description-fg">None configured.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {conditions.map((condition, index) => (
            <div
              key={`${condition.kind}-${condition.scriptPath ?? ""}-${index}`}
              className="rounded-sm border border-panel-border px-3 py-2 text-xs"
            >
              <div className="font-semibold text-foreground">
                {condition.kind}
              </div>
              <div className="text-description-fg">
                {condition.configured
                  ? (condition.description ?? "Configured")
                  : "Not configured"}
              </div>
              {condition.scriptPath && (
                <code className="mt-1 block break-all text-xxs text-editor-fg">
                  {condition.scriptPath}
                </code>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function ConditionsPanel({
  step,
}: {
  step: StepExecutionPreview;
}): React.ReactElement {
  const conditions = step.conditions;
  return (
    <div className="flex flex-col gap-5 p-4">
      <ConditionList title="Pre-conditions" conditions={conditions.pre} />
      <ConditionList title="End conditions" conditions={conditions.end} />
      <section>
        <h3 className="mb-2 text-sm font-semibold text-foreground">Retry</h3>
        <DefinitionList
          entries={[
            ["Maximum attempts", formatCount(conditions.retry.maxAttempts)],
            [
              "Backoff",
              conditions.retry.backoffSeconds == null
                ? "None"
                : `${conditions.retry.backoffSeconds}s`,
            ],
            ["Error behavior", conditions.errorBehavior ?? "Default"],
          ]}
        />
      </section>
    </div>
  );
}

function StepDetail({
  step,
  worktree,
  testRunPlacement,
  activeTab,
  onTabChange,
  onNavigateToTab,
  expandedChunks,
  onToggleChunk,
  selectedShell,
  onSelectShell,
}: {
  step: StepExecutionPreview;
  worktree: WorktreeExecutionPreview | undefined;
  testRunPlacement: TestRunPlacementPreview | undefined;
  activeTab: DryRunTab;
  onTabChange: (tab: DryRunTab) => void;
  onNavigateToTab: (tab: DryRunTab) => void;
  expandedChunks: Readonly<Record<string, boolean>>;
  onToggleChunk: (chunkIndex: number) => void;
  selectedShell: CommandDisplayShell | undefined;
  onSelectShell: (shell: CommandDisplayShell) => void;
}): React.ReactElement {
  const tabOverrides = useMemo(() => {
    const overrides: Partial<Record<DryRunTab, TabIconOverride>> = {};
    const worst = getWorstSeverity(step.diagnostics);
    if (worst) {
      const style = DIAGNOSTIC_SEVERITY_STYLE[worst];
      overrides[DRY_RUN_TABS.SUMMARY] = {
        badgeCodicon: style.icon,
        badgeColor: style.text,
      };
    }
    const permissionBadge = previewStepRunsHarness(step)
      ? getPermissionModeBadge(step.resolvedProperties.permissions.mode ?? "")
      : undefined;
    if (permissionBadge) {
      overrides[DRY_RUN_TABS.COMMAND] = permissionBadge;
    }
    return overrides;
  }, [step]);
  const workflowPath = getFileSubWorkflowPath(step);
  const ownWorktree = getInlineSubWorkflowWorktree(step);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-panel-border px-4 py-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-foreground">
            {stepLabel(step)}
          </div>
          <div className="mt-1 flex items-center gap-2 text-xxs text-description-fg">
            <StepKindIcon step={step} size={14} />
            <span>{stepKindDescription(step)}</span>
            {step.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.INLINE && (
              <span className="rounded-sm bg-badge-bg px-1 py-px text-badge-fg">
                {SUB_WORKFLOW_DASHBOARD_LABELS.workflow}
              </span>
            )}
            {ownWorktree && (
              <span
                className="inline-flex items-center gap-0.5 rounded-sm bg-badge-bg px-1 py-px text-badge-fg"
                title={SUB_WORKFLOW_DASHBOARD_LABELS.worktreeTitle}
                data-testid="dry-run-worktree-badge"
              >
                <Icon name="worktree-compact" />
                <span>
                  {ownWorktree.branch ?? SUB_WORKFLOW_DASHBOARD_LABELS.worktree}
                </span>
              </span>
            )}
          </div>
        </div>
        <span className="shrink-0 text-xxs text-description-fg">
          Step {step.stepIndex + 1}
        </span>
      </div>
      {nestedPreview(step) ? (
        <div className="overflow-y-auto p-4">
          <NestedWorkflowPreview
            nested={nestedPreview(step)!}
            worktree={ownWorktree ?? worktree}
          />
        </div>
      ) : workflowPath !== undefined ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <FileSubWorkflowPanel step={step} workflowPath={workflowPath} />
        </div>
      ) : (
        <>
          <SegmentedTabBar
            tabs={DRY_RUN_TAB_DEFINITIONS}
            activeTab={activeTab}
            onTabChange={onTabChange}
            ariaLabel="Dry run sections"
            harnessId={
              previewStepRunsHarness(step)
                ? step.resolvedProperties.harnessId
                : undefined
            }
            tabOverrides={tabOverrides}
            className="flex shrink-0 items-center border-b border-panel-border bg-sidebar-bg overflow-x-hidden h-10"
          />
          <div className="min-h-0 flex-1 overflow-y-auto">
            {activeTab === DRY_RUN_TABS.SUMMARY && (
              <SummaryPanel
                step={step}
                testRunPlacement={testRunPlacement}
                onNavigate={onNavigateToTab}
              />
            )}
            {activeTab === DRY_RUN_TABS.PAYLOAD && (
              <PayloadPanel
                step={step}
                expandedChunks={expandedChunks}
                onToggleChunk={onToggleChunk}
              />
            )}
            {activeTab === DRY_RUN_TABS.COMMAND && (
              <CommandPanel
                step={step}
                worktree={ownWorktree ?? worktree}
                selectedShell={selectedShell}
                onSelectShell={onSelectShell}
              />
            )}
            {activeTab === DRY_RUN_TABS.CONDITIONS && (
              <ConditionsPanel step={step} />
            )}
          </div>
        </>
      )}
    </div>
  );
}

const NestedPreviewDepth = React.createContext(0);

function NestedWorkflowPreview({
  nested,
  worktree,
}: {
  nested: InlineChildPreview;
  worktree: WorktreeExecutionPreview | undefined;
}): React.ReactElement {
  const depth = React.useContext(NestedPreviewDepth);
  const readOnly = useIsInlineProjectionReadOnly();
  const steps = useWorkflowStore((state) => state.steps);
  const finalStep = useWorkflowStore((state) => state.finalStep);
  const close = useExecutionPreviewStore((state) => state.close);
  const wrapper =
    nested.segment === STEP_KEY_FORMAT.FINAL_STEP
      ? finalStep
      : steps.find((step) => step._runtime?.stepId === nested.segment);
  return (
    <details className="rounded-sm border border-panel-border p-3">
      <summary className="cursor-pointer text-xs font-semibold text-foreground">
        {SUB_WORKFLOW_DASHBOARD_LABELS.previewRuns} {nested.summary}
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        {depth === 0 &&
          !readOnly &&
          wrapper &&
          !hasStarted(wrapper) &&
          nested.segment && (
            <button
              type="button"
              onClick={() => {
                openInlineWorkflowStep(
                  {
                    postMessage: (message) => {
                      const { type, ...payload } = message as {
                        type: string;
                        [key: string]: unknown;
                      };
                      sendMessage(type, payload);
                    },
                  },
                  nested.segment!
                );
                close();
              }}
            >
              {INLINE_WORKFLOW_CARD_TEXT.EDIT}{" "}
              {INLINE_WORKFLOW_CARD_TEXT.EDIT_ARROW}
            </button>
          )}
        <NestedPreviewDepth.Provider value={depth + 1}>
          {[
            ...nested.steps,
            ...(nested.finalStep ? [nested.finalStep] : []),
          ].map((step, index) => (
            <NestedStepDetail key={index} step={step} worktree={worktree} />
          ))}
        </NestedPreviewDepth.Provider>
      </div>
    </details>
  );
}

function NestedStepDetail({
  step,
  worktree,
}: {
  step: StepExecutionPreview;
  worktree: WorktreeExecutionPreview | undefined;
}): React.ReactElement {
  const [tab, setTab] = useState<DryRunTab>(DRY_RUN_TABS.SUMMARY);
  const [chunks, setChunks] = useState<Record<string, boolean>>({});
  const [shell, setShell] = useState<CommandDisplayShell>();
  return (
    <div className="rounded-sm border border-panel-border">
      <StepDetail
        step={step}
        worktree={worktree}
        testRunPlacement={undefined}
        activeTab={tab}
        onTabChange={setTab}
        onNavigateToTab={setTab}
        expandedChunks={chunks}
        onToggleChunk={(index) =>
          setChunks((current) => ({
            ...current,
            [`${step.stepIndex}:${index}`]:
              !current[`${step.stepIndex}:${index}`],
          }))
        }
        selectedShell={shell}
        onSelectShell={setShell}
      />
    </div>
  );
}

function Rail({
  preview,
  selection,
  onSelect,
}: {
  preview: WorkflowExecutionPreview;
  selection: RailSelection;
  onSelect: (selection: RailSelection) => void;
}): React.ReactElement {
  return (
    <nav
      className="flex w-[200px] shrink-0 flex-col border-r border-panel-border bg-sidebar-bg p-2"
      aria-label="Dry run sections"
    >
      <button
        type="button"
        className={`flex items-center gap-2 rounded-sm px-2 py-2 text-left text-xs transition-colors ${selection === PREVIEW_RAIL_SELECTIONS.OVERVIEW ? "bg-list-active-selection-bg text-list-active-fg" : "text-description-fg hover:bg-list-hover-bg hover:text-foreground"}`}
        onClick={() => onSelect(PREVIEW_RAIL_SELECTIONS.OVERVIEW)}
      >
        <Icon name="dashboard" />
        <span className="min-w-0 truncate">Overview</span>
      </button>
      <div className="my-2 border-t border-panel-border" />
      <div className="flex min-h-0 flex-col gap-1 overflow-y-auto">
        {preview.steps.map((step) => {
          const severity = getWorstSeverity(step.diagnostics);
          const style = severity
            ? DIAGNOSTIC_SEVERITY_STYLE[severity]
            : undefined;
          return (
            <button
              key={step.stepIndex}
              type="button"
              className={`flex items-center gap-2 rounded-sm px-2 py-2 text-left text-xs transition-colors ${selection === step.stepIndex ? "bg-list-active-selection-bg text-list-active-fg" : "text-description-fg hover:bg-list-hover-bg hover:text-foreground"}`}
              onClick={() => onSelect(step.stepIndex)}
              title={stepLabel(step)}
              aria-label={stepLabel(step)}
            >
              <span className="w-4 shrink-0 text-right text-xxs">
                {step.stepIndex + 1}
              </span>
              <StepKindIcon step={step} size={15} />
              <span className="min-w-0 flex-1 truncate">{stepLabel(step)}</span>
              {style && (
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${style.dot}`}
                  title={`${severity} diagnostic`}
                  aria-label={`${severity} diagnostic`}
                />
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

export const DryRunModal: React.FC<DryRunModalProps> = ({ scope }) => {
  const storeScope = useExecutionPreviewStore((state) => state.scope);
  const status = useExecutionPreviewStore((state) => state.status);
  const preview = useExecutionPreviewStore((state) => state.preview);
  const isStale = useExecutionPreviewStore((state) => state.isStale);
  const open = useExecutionPreviewStore((state) => state.open);
  const close = useExecutionPreviewStore((state) => state.close);
  // The host refuses Run and the host-side export from a projection.
  const isInlineProjection = useIsViewingInlineProjection();
  const [selection, setSelection] = useState<RailSelection>(
    scope.kind === PREVIEW_SCOPES.STEP
      ? scope.stepIndex
      : PREVIEW_RAIL_SELECTIONS.OVERVIEW
  );
  const [activeTabs, setActiveTabs] = useState<Record<number, DryRunTab>>({});
  const [expandedChunks, setExpandedChunks] = useState<Record<string, boolean>>(
    {}
  );
  const [selectedShells, setSelectedShells] = useState<
    Record<number, CommandDisplayShell>
  >({});
  const [copiedAction, setCopiedAction] = useState<
    "command" | "payload" | null
  >(null);
  const [contentRef, isNarrow] = useElementNarrow(640);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scopeStepIndex =
    scope.kind === PREVIEW_SCOPES.STEP ? scope.stepIndex : null;
  const compatibility = useCompatibilityDiagnostics({
    includePortabilityReport: scope.kind === PREVIEW_SCOPES.WORKFLOW,
  });

  useEffect(() => {
    setSelection(scopeStepIndex ?? PREVIEW_RAIL_SELECTIONS.OVERVIEW);
    setActiveTabs({});
    setExpandedChunks({});
    setSelectedShells({});
  }, [scope.kind, scopeStepIndex]);

  useEffect(
    () => () => {
      if (copyResetTimer.current) clearTimeout(copyResetTimer.current);
    },
    []
  );

  const handleCopy = useCallback(
    async (action: "command" | "payload", value: string | undefined) => {
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        setCopiedAction(action);
        if (copyResetTimer.current) clearTimeout(copyResetTimer.current);
        copyResetTimer.current = setTimeout(() => setCopiedAction(null), 1500);
      } catch {
        setCopiedAction(null);
      }
    },
    []
  );

  const handleExport = useCallback(() => {
    if (!preview) return;
    const content = formatJson(preview);
    const filename = `ctrlyoke-${preview.workflow.name.replace(/[^a-z0-9_]/gi, "-").toLowerCase()}-dry-run.json`;
    if (isStandalone) {
      downloadTextFile(filename, content);
    } else {
      sendMessage(MESSAGE_TYPES.EXPORT_CONTENT_PREVIEW, {
        content,
        language: "json",
        title: `Dry run — ${preview.workflow.name}`,
      });
    }
  }, [preview]);

  const handleRun = useCallback(() => {
    close();
    sendMessage(MESSAGE_TYPES.RUN);
  }, [close]);

  const handleRefresh = useCallback(() => {
    open(scope, getExecutionPreviewEditorSnapshot());
  }, [open, scope]);

  const handleOverviewTimelineNavigation = useCallback(
    (stepIndex: number, tab: DryRunTab) => {
      setSelection(stepIndex);
      setActiveTabs((current) => ({ ...current, [stepIndex]: tab }));
    },
    []
  );

  if (!storeScope || !sameScope(storeScope, scope)) return null;

  const activeStep =
    preview &&
    (scope.kind === PREVIEW_SCOPES.STEP
      ? stepForScope(preview, scope)
      : typeof selection === "number"
        ? preview.steps.find((step) => step.stepIndex === selection)
        : undefined);
  const activeTab = activeStep
    ? (activeTabs[activeStep.stepIndex] ?? DRY_RUN_TABS.SUMMARY)
    : DRY_RUN_TABS.SUMMARY;
  const activeCommandShell = activeStep?.command
    ? (selectedShells[activeStep.stepIndex] ?? activeStep.command.displayShell)
    : undefined;
  const commandText =
    activeStep?.command && activeCommandShell
      ? resolveCommandDisplayText(activeStep.command, activeCommandShell)
      : undefined;
  const payloadText = activeStep?.prompt
    ? buildExpandedPayloadText(activeStep.prompt)
    : undefined;
  const workflowNarrow = scope.kind === PREVIEW_SCOPES.WORKFLOW && isNarrow;
  const selectOptions: SelectOption[] = [
    {
      value: PREVIEW_RAIL_SELECTIONS.OVERVIEW,
      label: "Overview",
      description: "Workflow summary",
    },
    ...(preview?.steps.map((step) => ({
      value: String(step.stepIndex),
      label: `${step.stepIndex + 1}. ${stepLabel(step)}`,
      description: stepKindDescription(step),
    })) ?? []),
  ];

  return (
    <Modal
      isOpen
      title={`Dry Run${preview ? ` — ${preview.workflow.name}` : ""}`}
      onClose={close}
      size="full"
      bodyClassName="p-0"
      footer={
        <>
          <button
            type="button"
            className={`inline-flex items-center gap-1.5 px-2 py-1.5 text-sm rounded-sm transition-colors sm:px-3 ${commandText ? "text-description-fg hover:text-foreground" : "cursor-not-allowed text-description-fg opacity-50"}`}
            onClick={() => void handleCopy("command", commandText)}
            disabled={!commandText}
            title="Copy the exact command ctrlyoke will run — may reference generated files not yet written to disk"
            aria-label="Copy command"
          >
            <Icon
              name={
                copiedAction === "command" ? "codicon-check" : "codicon-copy"
              }
            />
            <span className="sm:hidden">Command</span>
            <span className="hidden sm:inline">Copy command</span>
          </button>
          <button
            type="button"
            className={`inline-flex items-center gap-1.5 px-2 py-1.5 text-sm rounded-sm transition-colors sm:px-3 ${payloadText ? "text-description-fg hover:text-foreground" : "cursor-not-allowed text-description-fg opacity-50"}`}
            onClick={() => void handleCopy("payload", payloadText)}
            disabled={!payloadText}
            title="Copy payload"
            aria-label="Copy payload"
          >
            <Icon
              name={
                copiedAction === "payload" ? "codicon-check" : "codicon-copy"
              }
            />
            <span className="sm:hidden">Payload</span>
            <span className="hidden sm:inline">Copy payload</span>
          </button>
          {(!isInlineProjection || isStandalone) && (
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-sm px-2 py-1.5 text-sm text-description-fg transition-colors hover:text-foreground sm:px-3"
              onClick={handleExport}
              disabled={!preview}
              title="Export"
              aria-label="Export"
            >
              <Icon name="cloud-download" />
              <span className="hidden sm:inline">Export</span>
            </button>
          )}
          {!isInlineProjection && (
            <button
              type="button"
              className="ml-auto inline-flex items-center gap-1.5 rounded-sm bg-btn-bg px-2 py-1.5 text-sm text-btn-fg transition-colors hover:bg-btn-hover sm:px-3"
              onClick={handleRun}
            >
              <Icon name="play" />
              <span className="min-[360px]:hidden">Run</span>
              <span className="hidden min-[360px]:inline">Run workflow</span>
            </button>
          )}
        </>
      }
    >
      {status === PREVIEW_STATUSES.CHECKING || !preview ? (
        <div className="flex min-h-48 items-center justify-center p-6 text-sm text-description-fg">
          <Icon name="loading" className="mr-2 animate-spin" />
          Preparing dry run…
        </div>
      ) : (
        <div
          ref={contentRef}
          className="flex h-full min-h-112 min-w-0 flex-col"
        >
          {isStale && (
            <div
              className="flex items-center gap-2 border-b border-warning-fg/40 bg-severity-warning-bg px-4 py-2 text-xs text-warning-fg"
              role="status"
            >
              <Icon name="warning" />
              <span>Definition changed —</span>
              <button
                type="button"
                className="ml-auto rounded-sm px-2 py-1 font-semibold underline hover:bg-toolbar-hover-bg"
                onClick={handleRefresh}
              >
                Refresh
              </button>
            </div>
          )}
          <SubstitutionBlockers blockers={preview.substitutionBlockers} />
          <UnfinishedSteps steps={preview.unfinishedSteps} />
          {workflowNarrow && (
            <div className="shrink-0 border-b border-panel-border p-3">
              <CustomSelect
                value={String(selection)}
                onChange={(value) =>
                  setSelection(
                    value === PREVIEW_RAIL_SELECTIONS.OVERVIEW
                      ? PREVIEW_RAIL_SELECTIONS.OVERVIEW
                      : Number(value)
                  )
                }
                options={selectOptions}
                triggerAriaLabel="Select dry run section"
              />
            </div>
          )}
          <div className="flex min-h-0 min-w-0 flex-1">
            {!workflowNarrow && scope.kind === PREVIEW_SCOPES.WORKFLOW && (
              <Rail
                preview={preview}
                selection={selection}
                onSelect={setSelection}
              />
            )}
            {selection === PREVIEW_RAIL_SELECTIONS.OVERVIEW &&
            scope.kind === PREVIEW_SCOPES.WORKFLOW ? (
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
                <OverviewPanel
                  preview={preview}
                  onNavigateToStepTab={handleOverviewTimelineNavigation}
                  portabilityReport={compatibility.portabilityReport}
                  portabilityReportChecking={compatibility.isChecking}
                />
              </div>
            ) : activeStep ? (
              <StepDetail
                step={activeStep}
                worktree={preview.worktree}
                testRunPlacement={preview.testRunPlacement}
                activeTab={activeTab}
                onTabChange={(tab) =>
                  setActiveTabs((current) => ({
                    ...current,
                    [activeStep.stepIndex]: tab,
                  }))
                }
                onNavigateToTab={(tab) =>
                  setActiveTabs((current) => ({
                    ...current,
                    [activeStep.stepIndex]: tab,
                  }))
                }
                expandedChunks={expandedChunks}
                onToggleChunk={(chunkIndex) => {
                  const key = `${activeStep.stepIndex}:${chunkIndex}`;
                  setExpandedChunks((current) => ({
                    ...current,
                    [key]: !current[key],
                  }));
                }}
                selectedShell={selectedShells[activeStep.stepIndex]}
                onSelectShell={(shell) =>
                  setSelectedShells((current) => ({
                    ...current,
                    [activeStep.stepIndex]: shell,
                  }))
                }
              />
            ) : (
              <div className="flex min-w-0 flex-1 items-center justify-center p-6 text-sm text-description-fg">
                The selected step is not available in this preview.
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
};
