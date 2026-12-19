import * as fs from "fs/promises";
import * as path from "path";
import type { CapabilitiesFile } from "../../types/CapabilitiesTypes";
import {
  CAPABILITIES_FILE,
  CTRLYOKE_DIR,
  HARNESS_IDS,
} from "../../types/DashboardConstants";

export const DEEPSEEK_V4_PRO = "opencode/deepseek-v4-pro";

export async function writeReasoningEffortCapabilitiesFixture(
  workspaceRoot: string
): Promise<void> {
  const capabilities: CapabilitiesFile = {
    generatedAt: 1,
    harnesses: [
      {
        id: HARNESS_IDS.OPENCODE_CLI,
        displayName: "OpenCode",
        available: true,
        models: [
          {
            value: DEEPSEEK_V4_PRO,
            label: "DeepSeek V4 Pro",
            reasoningEfforts: ["high", "max"],
          },
        ],
      },
    ],
  };
  const directory = path.join(workspaceRoot, CTRLYOKE_DIR);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    path.join(directory, CAPABILITIES_FILE),
    JSON.stringify(capabilities)
  );
}
