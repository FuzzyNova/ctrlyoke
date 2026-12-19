import { useSettingsStore } from "@store/settingsStore";
import { HARNESS_DISPLAY_NAMES } from "@utils/harnessDisplayNames";

/** Harness used by workflow-level controls, including inherited inline values. */
export function useWorkflowEffectiveHarness() {
  return useSettingsStore((state) => state.getEffectiveHarness());
}

/**
 * The workflow's effective harness and the "Workflow Properties: <harness>"
 * label its entry points (the narrow pull tab, the collapsed panel bar) show.
 */
export function useWorkflowPropertiesHarnessLabel() {
  const harness = useWorkflowEffectiveHarness();
  const name = HARNESS_DISPLAY_NAMES[harness] ?? harness;
  return { harness, label: `Workflow Properties: ${name}` };
}
