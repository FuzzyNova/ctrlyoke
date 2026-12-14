import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { SETTING_PATHS, type HarnessId } from "@root/types/DashboardConstants";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { navigateToWorkflowAddress } from "@utils/runNavigation";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { CustomSelect } from "@components/shared/CustomSelect";
import { HarnessDropdown } from "@components/shared/HarnessDropdown";
import { DROPDOWN_NAMESPACES } from "../../types/dropdownNamespaces";
import { LocalTextInput, LocalTextarea } from "@components/shared/LocalInputs";
import { SettingInputRow } from "../shared/SettingInputRow";
import { InheritedDim } from "../shared/InheritedDim";
import { settingsSearchSection } from "./settingsSearchAnchors";
import {
  INHERIT_DEFAULT_OPTION,
  OUTPUT_TABS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

const MAX_PROMPT_LINES = 500;

function PromptPreview({ text }: { text: string }) {
  const lines = text.split("\n");
  const truncated = lines.length > MAX_PROMPT_LINES;
  const display = truncated
    ? lines.slice(0, MAX_PROMPT_LINES).join("\n") + "\n... (truncated)"
    : text;
  return (
    <pre
      data-settings-search-ignore
      className="max-h-80 overflow-auto whitespace-pre-wrap rounded-sm border border-input-border bg-input-bg p-2 text-xs text-foreground"
    >
      {display}
    </pre>
  );
}

const DEFAULT_PROMPT = CTRLYOKE_SETTINGS_DEFAULTS.commit.systemPrompt;
const EMPTY_HIDDEN_VALUES: string[] = [];

export function CommitSection({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const commit = settings.settings.commit;
  const sources = settings.sources as Record<string, SettingSource>;
  const getModelsForHarness = useSettingsStore((s) => s.getModelsForHarness);
  const hiddenDropdownOptions = useUiStore((s) => s.hiddenDropdownOptions);
  const hideHarness = useUiStore((s) => s.hideDropdownOption);
  const unhideHarness = useUiStore((s) => s.unhideDropdownOption);
  const lastCommitMessageGeneration = useSettingsStore(
    (s) => s.lastCommitMessageGeneration
  );
  const rowProps = { sources, onReset, activeScope };
  const hiddenHarnesses =
    hiddenDropdownOptions[DROPDOWN_NAMESPACES.HARNESS] ?? EMPTY_HIDDEN_VALUES;

  // Resolve the effective harness for model discovery: explicit override or
  // the effective (possibly auto-detected) default harness.
  const defaultHarness = useSettingsStore((s) => s.globalSettings.harness);
  const effectiveHarness = (commit.harness as string) || defaultHarness;
  const discoveredModels = getModelsForHarness(effectiveHarness as HarnessId);
  const currentModel = (commit.model as string) ?? "";
  const handleViewFullOutput = () => {
    const record = useSettingsStore.getState().lastCommitMessageGeneration;
    if (!record?.workflowKey || !record.runRef) return;

    const address: WorkflowViewAddress = {
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      workflowKey: record.workflowKey as WorkflowViewAddress["workflowKey"],
      runRef: record.runRef as Extract<
        WorkflowViewAddress,
        { kind: "run" }
      >["runRef"],
    };
    const ui = useUiStore.getState();
    const targetWorkflowName = ui.loadedWorkflows.find(
      (workflow) => workflow.workflowKey === record.workflowKey
    )?.workflowName;
    ui.closeGlobalSettings();
    ui.setOutputCollapsed(false);
    ui.forceOutputTabForWorkflow(
      record.workflowKey as WorkflowViewAddress["workflowKey"],
      OUTPUT_TABS.OUTPUT
    );
    navigateToWorkflowAddress(getVsCodeApi(), address, targetWorkflowName);
  };
  const generationStatus = lastCommitMessageGeneration
    ? lastCommitMessageGeneration.staged
      ? "Used staged diff from git."
      : lastCommitMessageGeneration.includesUntrackedFiles
        ? "Used working tree diff plus generated hunks for untracked files."
        : "Used working tree diff because no staged diff was found."
    : null;
  const generationSource = lastCommitMessageGeneration
    ? lastCommitMessageGeneration.source === "scm"
      ? "VS Code SCM button"
      : "Workspace viewer"
    : null;
  const generatedAt = lastCommitMessageGeneration
    ? new Date(lastCommitMessageGeneration.generatedAt).toLocaleString()
    : null;

  return (
    // The page's only heading is Last Generation Input, so the intro is
    // searched under it.
    <div
      className="space-y-4"
      {...settingsSearchSection("commit.lastGenerationInput")}
    >
      <p className="text-xs text-description-fg">
        Configure the AI harness, model, and system prompt used when generating
        commit messages via the generate button (SCM panel, hosted dashboard) or
        the <code className="font-mono">ctrlyoke commit</code> CLI command.
      </p>

      <SettingInputRow
        settingKey="commit.harness"
        id="commit-harness"
        {...rowProps}
      >
        <InheritedDim>
          <HarnessDropdown
            id="commit-harness"
            schemaPath="commit.harness"
            value={(commit.harness as string) || INHERIT_DEFAULT_OPTION}
            onChange={(value) =>
              onUpdate(
                "commit.harness",
                value === INHERIT_DEFAULT_OPTION ? "" : value
              )
            }
            showDefault={true}
            defaultLabel="Inherit active harness"
            showStatus={false}
            hiddenValues={hiddenHarnesses}
            onHideOption={(value) =>
              hideHarness(DROPDOWN_NAMESPACES.HARNESS, value)
            }
            onUnhideOption={(value) =>
              unhideHarness(DROPDOWN_NAMESPACES.HARNESS, value)
            }
            triggerAriaLabel="Choose commit message harness"
            triggerTitle="Choose the harness used for commit message generation"
          />
        </InheritedDim>
      </SettingInputRow>

      <SettingInputRow
        settingKey="commit.model"
        id="commit-model"
        {...rowProps}
      >
        {discoveredModels.length > 0 ? (
          <CustomSelect
            id="commit-model"
            value={currentModel}
            onChange={(v) => onUpdate("commit.model", v || "")}
            schemaPath="commit.model"
            options={discoveredModels}
          />
        ) : (
          <LocalTextInput
            id="commit-model"
            value={currentModel}
            onCommit={(v) => onUpdate("commit.model", v)}
            placeholder="Harness default"
            className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border"
          />
        )}
      </SettingInputRow>

      <SettingInputRow
        settingKey="commit.systemPrompt"
        id="commit-prompt"
        {...rowProps}
      >
        <LocalTextarea
          id="commit-prompt"
          rows={5}
          value={commit.systemPrompt as string}
          onCommit={(v) => onUpdate(SETTING_PATHS.COMMIT_SYSTEM_PROMPT, v)}
          placeholder={DEFAULT_PROMPT}
          className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border resize-y font-mono"
        />
      </SettingInputRow>

      <div className="border-t border-panel-border pt-3 space-y-2">
        <h3 className="text-xs font-semibold uppercase text-description-fg tracking-wide">
          Last Generation Input
        </h3>

        <p className="text-xs text-description-fg">
          Shows the most recent real git diff text appended to the commit prompt
          before ctrlyoke asked the selected harness to generate a commit
          message. Opening this section does not run git or generate a new
          preview.
        </p>

        {generationSource ? (
          <div className="text-xs text-description-fg">
            Last triggered from: {generationSource}
          </div>
        ) : null}

        {generatedAt ? (
          <div className="text-xs text-description-fg">
            Generated at: {generatedAt}
          </div>
        ) : null}

        {lastCommitMessageGeneration?.commands.length ? (
          <div className="text-xs text-description-fg">
            Git commands:
            <pre
              data-settings-search-ignore
              className="mt-1 max-h-20 overflow-auto whitespace-pre-wrap rounded-sm border border-input-border bg-input-bg p-2 text-xs text-foreground"
            >
              {lastCommitMessageGeneration.commands.join("\n")}
            </pre>
          </div>
        ) : null}

        {lastCommitMessageGeneration?.workingDirectory ? (
          <div className="text-xs text-description-fg">
            Working directory:{" "}
            <code data-settings-search-ignore className="font-mono">
              {lastCommitMessageGeneration.workingDirectory}
            </code>
          </div>
        ) : null}

        {generationStatus ? (
          <div className="text-xs text-description-fg">{generationStatus}</div>
        ) : null}

        {lastCommitMessageGeneration?.truncated ? (
          <div className="text-xs text-warning-fg">
            The diff was truncated before being sent to the AI.
          </div>
        ) : null}

        {lastCommitMessageGeneration ? (
          <>
            {lastCommitMessageGeneration.workflowKey &&
            lastCommitMessageGeneration.runRef ? (
              <button
                type="button"
                className="text-xs text-link-fg hover:text-link-active-fg underline"
                onClick={handleViewFullOutput}
              >
                View full output
              </button>
            ) : null}

            {lastCommitMessageGeneration.cliCommand ? (
              <div className="space-y-1">
                <div className="text-xs font-semibold text-description-fg">
                  Harness command:
                </div>
                <pre
                  data-settings-search-ignore
                  className="overflow-auto whitespace-pre-wrap rounded-sm border border-input-border bg-input-bg p-2 text-xs text-foreground"
                >
                  {lastCommitMessageGeneration.cliCommand}
                </pre>
              </div>
            ) : null}

            <div className="space-y-1">
              <div className="text-xs font-semibold text-description-fg">
                Prompt sent to harness:
              </div>
              <PromptPreview
                text={
                  lastCommitMessageGeneration.prompt ??
                  lastCommitMessageGeneration.output
                }
              />
            </div>

            {lastCommitMessageGeneration.generatedMessage ? (
              <div className="space-y-1">
                <div className="text-xs font-semibold text-description-fg">
                  Generated message:
                </div>
                <pre
                  data-settings-search-ignore
                  className="overflow-auto whitespace-pre-wrap rounded-sm border border-input-border bg-input-bg p-2 text-xs text-foreground"
                >
                  {lastCommitMessageGeneration.generatedMessage}
                </pre>
              </div>
            ) : null}
          </>
        ) : (
          <pre className="min-h-20 overflow-auto whitespace-pre-wrap rounded-sm border border-input-border bg-input-bg p-2 text-xs text-foreground">
            No commit message generation has run yet.
          </pre>
        )}
      </div>
    </div>
  );
}
