import { TEMPLATE_SOURCES } from "@root/types/DashboardConstants";
import type { SelectOption } from "@root/types/SelectOption";
import type { TemplateInfo } from "@store/uiStore";

/** Headings a template picker lists templates under, in display order. */
export const TEMPLATE_GROUP_LABELS = {
  builtIn: "Built-in",
  workspace: "Custom (Workspace)",
  user: "Custom (User)",
} as const;

const GROUP_ORDER = [
  TEMPLATE_GROUP_LABELS.builtIn,
  TEMPLATE_GROUP_LABELS.workspace,
  TEMPLATE_GROUP_LABELS.user,
] as const;

function templateGroup(
  template: Pick<TemplateInfo, "isBuiltIn" | "source">
): (typeof GROUP_ORDER)[number] {
  if (template.isBuiltIn) return TEMPLATE_GROUP_LABELS.builtIn;
  return template.source === TEMPLATE_SOURCES.USER
    ? TEMPLATE_GROUP_LABELS.user
    : TEMPLATE_GROUP_LABELS.workspace;
}

/**
 * CustomSelect options for a template picker: built-in templates first, then
 * workspace, then user templates, each under its heading. Templates keep their
 * given order within a group.
 */
export function templateSelectOptions(
  templates: readonly TemplateInfo[]
): SelectOption[] {
  return GROUP_ORDER.flatMap((group) =>
    templates
      .filter((template) => templateGroup(template) === group)
      .map((template) => ({
        value: template.id,
        label: template.name,
        group,
      }))
  );
}
