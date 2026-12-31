import * as path from "path";
import {
  CLI_DISTRIBUTIONS,
  type CliDistribution,
  CLI_DISTRIBUTION_LABELS,
  INSTALLATION_KIND_LABELS,
} from "../types/DashboardConstants";
import {
  INSTALLATION_KINDS,
  isBundledInExtension,
  type InstallationKind,
  type InstallationRecord,
} from "./CtrlyokeInstallations";
import { foldPathForCompare } from "./PathCasing";

export { CLI_DISTRIBUTIONS, type CliDistribution };
export { INSTALLATION_KIND_LABELS };
export { CLI_DISTRIBUTION_LABELS };

export const CLI_ABOUT_JSON_SCHEMA_VERSION = 1;

export interface CliAboutInfo {
  schemaVersion: typeof CLI_ABOUT_JSON_SCHEMA_VERSION;
  version: string;
  packageRoot: string;
  distribution: CliDistribution;
  nodeVersion: string;
  stateHome: string;
  otherInstallations: Array<{
    kind: InstallationKind;
    version: string;
    packageRoot: string;
    lastSeen: string;
  }>;
}

/** Browser-safe payload requested when the About tab opens. */
export interface DashboardAboutInfo {
  version: string;
  distribution: CliDistribution;
  nodeVersion: string;
  packageRoot: string;
  harnesses: Array<{
    harnessId: string;
    minimumVersion: string;
    testedWithVersion: string;
  }>;
}

/** Facts used by the CLI and dashboard, with filesystem probing kept host-side. */
export function getCliDistribution(packageRoot: string): CliDistribution {
  return isBundledInExtension(packageRoot)
    ? CLI_DISTRIBUTIONS.VSCODE_EXTENSION
    : CLI_DISTRIBUTIONS.NPM;
}

export function buildCliAboutInfo(
  version: string,
  packageRoot: string,
  installations: readonly InstallationRecord[],
  nodeVersion: string,
  stateHome: string
): CliAboutInfo {
  const self = foldPathForCompare(path.resolve(packageRoot));
  return {
    schemaVersion: CLI_ABOUT_JSON_SCHEMA_VERSION,
    version,
    packageRoot,
    distribution: getCliDistribution(packageRoot),
    nodeVersion,
    stateHome,
    otherInstallations: installations
      .filter(
        (record) =>
          record.kind !== INSTALLATION_KINDS.CLI ||
          foldPathForCompare(path.resolve(record.packageRoot)) !== self
      )
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .map((record) => ({
        kind: record.kind,
        version: record.version,
        packageRoot: record.packageRoot,
        lastSeen: new Date(record.lastSeen).toISOString(),
      })),
  };
}

export function formatCliAboutInfo(info: CliAboutInfo): string {
  const lines = [
    `ctrlyoke ${info.version}`,
    `  Installed as:  ${CLI_DISTRIBUTION_LABELS[info.distribution]}`,
    `  Package root:  ${info.packageRoot}`,
    `  Node.js:       ${info.nodeVersion}`,
    `  State home:    ${info.stateHome}`,
  ];
  if (info.otherInstallations.length > 0) {
    lines.push("", "Other installations on this machine:");
    for (const other of info.otherInstallations) {
      lines.push(
        `  ${INSTALLATION_KIND_LABELS[other.kind]} ${other.version}  ${other.packageRoot}  (last used ${other.lastSeen})`
      );
    }
  }
  return lines.join("\n");
}
