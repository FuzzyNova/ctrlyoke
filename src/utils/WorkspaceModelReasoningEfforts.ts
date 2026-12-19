import type { ModelReasoningEffortLookup } from "../types/CapabilitiesTypes";
import {
  modelReasoningEffortsFromCapabilities,
  readCapabilities,
} from "./CapabilitiesFile";
import { buildHarnessModelOptions } from "./HarnessModelOptions";
import { Log } from "./Log";
import { isRegistryInitialized } from "./ModelRegistry";

/** Use live discovery when available and the workspace snapshot in headless hosts. */
export async function getWorkspaceModelReasoningEfforts(
  workspaceRoot: string | undefined
): Promise<ModelReasoningEffortLookup | undefined> {
  if (isRegistryInitialized()) return buildHarnessModelOptions();
  if (!workspaceRoot) return undefined;
  try {
    return modelReasoningEffortsFromCapabilities(
      await readCapabilities(workspaceRoot)
    );
  } catch (error) {
    // This optional snapshot must not prevent CLI runs or previews.
    Log.debug(
      "[ReasoningEffort] Could not read workspace capabilities:",
      error
    );
    return undefined;
  }
}
