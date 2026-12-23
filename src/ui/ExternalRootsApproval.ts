import * as path from "path";
import * as fs from "fs/promises";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";
import {
  ExternalRootsTrustStore,
  externalRootsTrustStore,
} from "../config/ExternalRootsTrustStore";
import {
  EXTERNAL_FILE_TRUST_RESULTS,
  EXTERNAL_FILE_TRUST_SCOPES,
  TRUST_DECISIONS,
  type ExternalFileTrustResult,
} from "../types/DashboardConstants";
import type { ChoiceRequest, UserInteractionPort } from "./UserInteractionPort";
import { NullUserInteractionPort } from "./UserInteractionPort";
import { escapeUntrustedDisplayText } from "../utils/EscapeUntrustedDisplayText";
import { realpathOrSelf } from "../utils/PathSecurity";
import * as os from "os";

export interface ExternalFileTrustContext {
  port: UserInteractionPort;
  workspaceRoot?: string;
  workflowSourcePath?: string;
  onWorkflowRootsUpdated?: (roots: string[]) => Promise<void>;
  trustStore?: Pick<ExternalRootsTrustStore, "setDecisions">;
  allowOpenOnce?: boolean;
  openOnceLabel?: string;
}

export async function confirmExternalFileTrust(
  candidatePath: string,
  context: ExternalFileTrustContext = { port: new NullUserInteractionPort() }
): Promise<ExternalFileTrustResult> {
  if (!ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks())
    return EXTERNAL_FILE_TRUST_RESULTS.DENIED;
  const realPath = realpathOrSelf(path.resolve(candidatePath));
  const isDirectory = await fs
    .stat(realPath)
    .then((s) => s.isDirectory())
    .catch(() => false);
  const folder = isDirectory ? realPath : path.dirname(realPath);
  const choices: ChoiceRequest["choices"] = [];
  if (context.allowOpenOnce)
    choices.push({
      value: EXTERNAL_FILE_TRUST_RESULTS.OPEN_ONCE,
      label: context.openOnceLabel ?? "Open once (read-only)",
    });
  choices.push({
    value: EXTERNAL_FILE_TRUST_SCOPES.USER,
    label: "Trust folder for me",
  });
  if (context.workspaceRoot)
    choices.push({
      value: EXTERNAL_FILE_TRUST_SCOPES.WORKSPACE,
      label: "Trust folder for this workspace",
    });
  const choice = await context.port.requestChoice({
    id: crypto.randomUUID(),
    title: "Open external file",
    detail: trustTargetDetail(candidatePath, realPath),
    choices,
  });
  if (!choice) return EXTERNAL_FILE_TRUST_RESULTS.DENIED;
  if (choice === EXTERNAL_FILE_TRUST_RESULTS.OPEN_ONCE) {
    return context.allowOpenOnce
      ? EXTERNAL_FILE_TRUST_RESULTS.OPEN_ONCE
      : EXTERNAL_FILE_TRUST_RESULTS.DENIED;
  }
  const folders: string[] = [];
  for (let current = folder; ; current = path.dirname(current)) {
    folders.push(current);
    if (current === path.dirname(current)) break;
  }
  const selected = await context.port.requestChoice({
    id: crypto.randomUUID(),
    title: "Choose a folder",
    detail: agentsReceiveTrustedFoldersText(),
    choices: folders.map((item) => ({
      value: item,
      label: escapeUntrustedDisplayText(item, { escapeNewlines: true }),
    })),
  });
  // A browser answers this, so accept only a folder that was offered.
  if (!selected || !folders.includes(selected))
    return EXTERNAL_FILE_TRUST_RESULTS.DENIED;
  const home = realpathOrSelf(os.homedir());
  const root = path.parse(selected).root;
  const risky =
    selected === root ||
    selected === home ||
    home.startsWith(
      selected.endsWith(path.sep) ? selected : selected + path.sep
    );
  if (risky) {
    const confirmed = await context.port.requestChoice({
      id: crypto.randomUUID(),
      title: "Trust a sensitive folder?",
      detail: `Agents may also receive ${escapeUntrustedDisplayText(selected, { escapeNewlines: true })}.`,
      choices: [
        { value: "cancel", label: "Cancel" },
        { value: "confirm", label: "Trust this folder" },
      ],
    });
    if (confirmed !== "confirm") return EXTERNAL_FILE_TRUST_RESULTS.DENIED;
  }
  if (choice === EXTERNAL_FILE_TRUST_SCOPES.USER)
    await ConfigurationUtils.addUserAllowedExternalFileRoot(selected);
  else if (
    choice === EXTERNAL_FILE_TRUST_SCOPES.WORKSPACE &&
    context.workspaceRoot
  ) {
    await ConfigurationUtils.addWorkspaceAllowedExternalFileRoot(selected);
    await (context.trustStore ?? externalRootsTrustStore).setDecisions(
      ExternalRootsTrustStore.canonicalizeRoot(context.workspaceRoot),
      [selected],
      TRUST_DECISIONS.ALLOW
    );
  } else return EXTERNAL_FILE_TRUST_RESULTS.DENIED;
  return EXTERNAL_FILE_TRUST_RESULTS.TRUSTED;
}
function agentsReceiveTrustedFoldersText(): string {
  return "Workflows that inherit trusted folders pass them to their agents too.";
}
function trustTargetDetail(candidate: string, real: string): string {
  const asked = escapeUntrustedDisplayText(path.resolve(candidate), {
    escapeNewlines: true,
  });
  const actual = escapeUntrustedDisplayText(real, { escapeNewlines: true });
  return path.resolve(candidate) === real
    ? actual
    : `Link path: ${asked}\nReal path: ${actual}`;
}

export async function promptBatchApprovalForPendingWorkflowExternalRoots(
  workspaceRoot: string,
  workflowSourcePath: string,
  requestedRoots: readonly string[],
  port: UserInteractionPort = new NullUserInteractionPort(),
  store: Pick<
    ExternalRootsTrustStore,
    "getApprovedRoots" | "getPendingRoots" | "setDecisions"
  > = externalRootsTrustStore,
  isWorkspaceTrusted: () => boolean = () => true
): Promise<void> {
  if (!isWorkspaceTrusted()) return;
  const workspaceIdentity =
    ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot);
  const workflowIdentity = ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
    workspaceRoot,
    workflowSourcePath
  );
  const pendingRoots = ConfigurationUtils.getPendingWorkflowExternalFileRoots(
    workspaceIdentity,
    workflowIdentity,
    requestedRoots,
    store
  );
  await promptBatchApprovalForPendingRoots(
    workflowIdentity,
    pendingRoots,
    `This workflow requests ${pendingRoots.length} external file root(s)`,
    port,
    store
  );
}

export async function promptBatchApprovalForPendingRoots(
  scopeIdentity: string,
  pendingRoots: readonly string[],
  title: string,
  port: UserInteractionPort,
  store: Pick<ExternalRootsTrustStore, "setDecisions"> = externalRootsTrustStore
): Promise<void> {
  if (pendingRoots.length === 0 || !port.canPrompt()) {
    return;
  }

  const result = await port.requestBatchApproval({
    id: crypto.randomUUID(),
    title,
    description:
      "Uncheck a folder to keep it blocked. Dismissing asks again next time.",
    items: pendingRoots.map((root) => ({
      value: root,
      label: escapeUntrustedDisplayText(root, { escapeNewlines: true }),
      checked: true,
    })),
  });
  if (!result) return;

  if (result.approvedValues.length > 0) {
    await store.setDecisions(
      scopeIdentity,
      result.approvedValues,
      TRUST_DECISIONS.ALLOW
    );
  }
  if (result.deniedValues.length > 0) {
    await store.setDecisions(
      scopeIdentity,
      result.deniedValues,
      TRUST_DECISIONS.DENY
    );
  }
}
