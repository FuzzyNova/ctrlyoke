import {
  readLiveInstallations,
} from "../utils/CtrlyokeInstallations";
import { ctrlyokeStateHome } from "../utils/ProjectStatePaths";
import {
  buildCliAboutInfo as buildAboutInfo,
  formatCliAboutInfo,
  type CliAboutInfo,
} from "../utils/CliAboutInfo";

export {
  CLI_ABOUT_JSON_SCHEMA_VERSION,
  CLI_DISTRIBUTIONS,
  formatCliAboutInfo,
  INSTALLATION_KIND_LABELS,
} from "../utils/CliAboutInfo";
export { buildCliAboutInfo };
export type { CliAboutInfo, CliDistribution } from "../utils/CliAboutInfo";

/**
 * What `ctrlyoke about` reports. `--version` stays a bare version string
 * because scripts compare it; this is where support tells the npm copy from
 * the one bundled in the VS Code extension (CLI_DISTRIBUTION_PLAN.md §3.4).
 */
const buildCliAboutInfo = (
  version: string,
  packageRoot: string,
  installations: Parameters<typeof buildAboutInfo>[2]
): CliAboutInfo =>
  buildAboutInfo(
    version,
    packageRoot,
    installations,
    process.version,
    ctrlyokeStateHome()
  );

export async function aboutCommand(
  version: string,
  packageRoot: string,
  options: { json?: boolean },
  writeOut: (message: string) => void
): Promise<void> {
  const info = buildCliAboutInfo(
    version,
    packageRoot,
    await readLiveInstallations()
  );
  writeOut(options.json ? JSON.stringify(info) : formatCliAboutInfo(info));
}
