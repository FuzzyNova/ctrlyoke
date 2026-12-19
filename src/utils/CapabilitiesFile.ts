import * as fs from "fs/promises";
import * as path from "path";
import type {
  CapabilitiesFile,
  ModelReasoningEffortLookup,
} from "../types/CapabilitiesTypes";
import {
  CAPABILITIES_FILE,
  CTRLYOKE_DIR,
  NODE_ERROR_CODES,
  isHarnessId,
} from "../types/DashboardConstants";
import { getErrorMessage, hasErrnoCode } from "./ErrorUtils";

/** A missing snapshot is normal before the extension has published capabilities. */
export async function readCapabilities(
  workspaceRoot: string
): Promise<CapabilitiesFile | null> {
  const capabilitiesPath = path.join(
    workspaceRoot,
    CTRLYOKE_DIR,
    CAPABILITIES_FILE
  );
  let content: string;
  try {
    content = await fs.readFile(capabilitiesPath, "utf8");
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return null;
    throw error;
  }
  try {
    return JSON.parse(content) as CapabilitiesFile;
  } catch (error) {
    throw new Error(
      `${CAPABILITIES_FILE} is invalid JSON: ${getErrorMessage(error)}`
    );
  }
}

export function modelReasoningEffortsFromCapabilities(
  capabilities: CapabilitiesFile | null
): ModelReasoningEffortLookup | undefined {
  if (!Array.isArray(capabilities?.harnesses)) return undefined;
  return Object.fromEntries(
    capabilities.harnesses
      .filter(
        (harness) => isHarnessId(harness?.id) && Array.isArray(harness.models)
      )
      .map((harness) => [harness.id, harness.models])
  );
}
