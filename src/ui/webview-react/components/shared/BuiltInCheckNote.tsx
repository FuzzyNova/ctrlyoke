import React from "react";
import {
  builtInCheckerDescription,
  describeCheckerProblem,
} from "@root/types/BuiltInConditionCheckers";
import {
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  DOCS_URLS,
} from "@root/types/DashboardConstants";
import { FieldDiagnostic } from "./FieldDiagnostic";

/** What every built-in check has in common, said once beside its description. */
export const BUILT_IN_CHECK_COMMON_TEXT =
  "It prints nothing when it passes and the reason when it fails, and it fails outside a Git repository.";

/**
 * Explains a `ctrlyoke:<name>` script: what the check does and a link to the
 * docs, or why the reference can't run. Renders nothing for any other script.
 */
export const BuiltInCheckNote: React.FC<{ id: string; script: string }> = ({
  id,
  script,
}) => {
  const problem = describeCheckerProblem(script);
  if (problem) {
    return (
      <FieldDiagnostic
        id={id}
        diagnostics={[
          {
            severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
            message: problem.charAt(0).toUpperCase() + problem.slice(1),
          },
        ]}
      />
    );
  }
  const description = builtInCheckerDescription(script);
  if (!description) return null;
  return (
    <p
      id={id}
      className="text-xxs text-description-fg"
      data-testid="built-in-check-note"
    >
      Built-in check, run by ctrlyoke itself with no shell:{" "}
      <code>{script.trim()}</code>. {description} {BUILT_IN_CHECK_COMMON_TEXT}{" "}
      <a
        href={DOCS_URLS.BUILT_IN_CHECKS}
        target="_blank"
        rel="noreferrer"
        className="text-link-fg hover:underline"
      >
        About built-in checks
      </a>
    </p>
  );
};
