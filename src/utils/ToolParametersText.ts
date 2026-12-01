/**
 * The `key: value` text a tool or MCP call's parameters render as. Shared by
 * the output pane (layout, find) and the run-view stub, which records the
 * text's shape before the parameters leave the event.
 */
export function formatToolParametersText(
  parameters?: Record<string, unknown>
): string {
  if (parameters == null || Object.keys(parameters).length === 0) {
    return "";
  }

  return Object.entries(parameters)
    .map(
      ([key, value]) =>
        `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`
    )
    .join("\n");
}
