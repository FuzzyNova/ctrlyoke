import { HARNESS_IDS, MODEL_NONE_OPTION } from "../types/DashboardConstants";
import type { CapabilitiesModel } from "../types/CapabilitiesTypes";
import {
  getCliSupportedModelIdsSync,
  getClaudeModelsSync,
  getCodexModelsSync,
  getOpenCodeModelIdsSync,
  getOpenCodeReasoningEfforts,
  getQwenModelIdsSync,
  getHarnessModelIdsSync,
  getAntigravityModelLabelSync,
} from "./ModelRegistry";
import {
  COPILOT_AUTO_MODEL,
  getModelDisplayName,
  ANTIGRAVITY_CLI_MODEL_LABELS,
} from "./ModelConstants";
import { antigravityFamilyModelOptions } from "./AntigravityModelFamilies";

/**
 * Model options for every harness, `MODEL_NONE_OPTION` first. The dashboard's model
 * pickers and VS Code's workflow-file `model` completions read this one list.
 * An option the harness hides from its own picker carries `hidden: true`.
 */
export function buildHarnessModelOptions(): Record<
  string,
  CapabilitiesModel[]
> {
  const cliModelIds = getCliSupportedModelIdsSync();
  const hiddenModels = new Set(["copilot-fast"]);

  const noneOption = { ...MODEL_NONE_OPTION };

  const copilotCliOptions = [
    noneOption,
    { value: COPILOT_AUTO_MODEL, label: "Auto" },
    ...cliModelIds
      .filter((id) => !hiddenModels.has(id))
      .map((id) => ({
        value: id,
        label: getModelDisplayName(id),
      })),
  ];

  const claudeCliOptions = [noneOption, ...getClaudeModelsSync()];

  const codexCliOptions = [noneOption, ...getCodexModelsSync()];

  const openCodeCliOptions = [
    noneOption,
    ...getOpenCodeModelIdsSync().map((id) => {
      const reasoningEfforts = getOpenCodeReasoningEfforts(id);
      return {
        value: id,
        label: id,
        ...(reasoningEfforts
          ? { reasoningEfforts: [...reasoningEfforts] }
          : {}),
      };
    }),
  ];

  const qwenCliOptions = [
    noneOption,
    ...getQwenModelIdsSync().map((id) => ({
      value: id,
      label: id,
    })),
  ];

  const antigravityCliOptions = [
    noneOption,
    // One entry per family: the effort picker carries the tier the IDs spell.
    ...antigravityFamilyModelOptions(
      getHarnessModelIdsSync(HARNESS_IDS.ANTIGRAVITY_CLI),
      (id) =>
        getAntigravityModelLabelSync(id) ??
        ANTIGRAVITY_CLI_MODEL_LABELS[id] ??
        id
    ),
  ];

  return {
    [HARNESS_IDS.COPILOT_CLI]: copilotCliOptions,
    [HARNESS_IDS.CLAUDE_CLI]: claudeCliOptions,
    [HARNESS_IDS.CODEX_CLI]: codexCliOptions,
    [HARNESS_IDS.OPENCODE_CLI]: openCodeCliOptions,
    [HARNESS_IDS.QWEN_CLI]: qwenCliOptions,
    [HARNESS_IDS.ANTIGRAVITY_CLI]: antigravityCliOptions,
  };
}
