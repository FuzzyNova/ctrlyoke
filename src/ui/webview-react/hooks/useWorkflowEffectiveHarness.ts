import { useSettingsStore } from "@store/settingsStore";

/** Harness used by workflow-level controls, including inherited inline values. */
export function useWorkflowEffectiveHarness() {
  return useSettingsStore((state) => state.getEffectiveHarness());
}
