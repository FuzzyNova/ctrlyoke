import React from "react";
import { RawToolCallSection } from "./RawToolCallSection";
import { TOOL_CALL_EXPANSION_SECTIONS } from "@root/types/DashboardConstants";
import {
  allHarnesses,
  type ListHarnessesResult,
} from "@root/utils/ctrlyokeToolViews/listHarnessesModel";
import type { ToolViewBodyProps } from "./WorkflowStatusView";
export const ListHarnessesBody: React.FC<ToolViewBodyProps> = ({
  result,
  data,
  expansion,
  onExpansionChange,
  paramsFindMatches,
  outputFindMatches,
  errorFindMatches,
}) => {
  const modelsExpanded = expansion.listHarnessModelsExpanded ?? false;
  const harnesses = allHarnesses(result as ListHarnessesResult);
  const hasModels = harnesses.some((h) => !!h.models?.length);
  return (
    <div className="space-y-2 text-(length:--cy-output-font-size-sm)">
      <ul className="flex flex-wrap gap-2">
        {harnesses.map((harness) => (
          <li key={harness.id} className="space-y-1">
            <span
              className={`inline-flex rounded-full px-2 py-1 ${harness.available ? "bg-(--vscode-testing-iconPassed)/20 text-(--vscode-testing-iconPassed)" : "bg-muted text-muted-foreground"}`}
            >
              {harness.displayName} ·{" "}
              {harness.available ? "available" : "unavailable"}
            </span>
            {modelsExpanded &&
              (harness.models?.length ? (
                <div className="px-2 text-muted-foreground">
                  {harness.models.join(", ")}
                </div>
              ) : null)}
          </li>
        ))}
      </ul>
      {hasModels && (
        <button
          type="button"
          className="text-bash-expand-link cursor-pointer bg-transparent p-0 text-(length:--cy-output-font-size-sm) hover:underline"
          aria-expanded={modelsExpanded}
          onClick={() =>
            onExpansionChange(
              TOOL_CALL_EXPANSION_SECTIONS.LIST_HARNESS_MODELS,
              !modelsExpanded
            )
          }
        >
          {modelsExpanded ? "Hide models" : "Show models"}
        </button>
      )}
      <RawToolCallSection
        data={data}
        paramsFindMatches={paramsFindMatches}
        outputFindMatches={outputFindMatches}
        errorFindMatches={errorFindMatches}
        expansion={expansion}
        onExpansionChange={onExpansionChange}
        buttonClassName={`text-bash-expand-link cursor-pointer bg-transparent p-0 text-(length:--cy-output-font-size-sm) hover:underline${hasModels ? " ml-3" : ""}`}
      />
    </div>
  );
};
