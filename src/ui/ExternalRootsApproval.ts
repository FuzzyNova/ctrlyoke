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
  EXTERNAL_FILE_TRUST_WARNING_ANSWERS,
  TRUST_DECISIONS,
  type ExternalFileTrustResult,
} from "../types/DashboardConstants";
import type { UserInteractionPort } from "./UserInteractionPort";
import { NullUserInteractionPort } from "./UserInteractionPort";
import { escapeUntrustedDisplayText } from "../utils/EscapeUntrustedDisplayText";
import { isPathWithinDirectory, realpathOrSelf } from "../utils/PathSecurity";
import * as os from "os";

export interface ExternalFileTrustContext {
  port: UserInteractionPort;
  workspaceRoot?: string;
  trustStore?: Pick<ExternalRootsTrustStore, "setDecisions">;
  allowOpenOnce?: boolean;
  openOnceLabel?: string;
}

/**
 * The "Open external file" dialog: open the file once, or trust a folder above
 * it for the user or the workspace.
 */
export async function confirmExternalFileTrust(
  candidatePath: string,
  context: ExternalFileTrustContext = { port: new NullUserInteractionPort() }
): Promise<ExternalFileTrustResult> {
  const { DENIED, OPEN_ONCE, TRUSTED } = EXTERNAL_FILE_TRUST_RESULTS;
  if (!ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks())
    return DENIED;
  const realPath = realpathOrSelf(path.resolve(candidatePath));
  const isDirectory = await fs.stat(realPath).then(
    (stat) => stat.isDirectory(),
    () => false
  );

  const choice = await askHowToOpen(
    trustTargetDetail(candidatePath, realPath),
    isDirectory,
    context
  );
  if (!choice) return DENIED;
  if (choice === OPEN_ONCE) return OPEN_ONCE;

  const folder = await askWhichFolder(
    isDirectory ? realPath : path.dirname(realPath),
    context.port
  );
  if (!folder) return DENIED;
  if (isSensitiveFolder(folder) && !(await confirmTrust(folder, context.port)))
    return DENIED;
  await trustFolder(folder, choice, context);
  return TRUSTED;
}

/**
 * Ask a question and accept only an answer that was offered: a browser
 * answers, so the value can be anything.
 */
async function askChoice<T extends string>(
  port: UserInteractionPort,
  title: string,
  detail: string,
  choices: ReadonlyArray<{ value: T; label: string }>
): Promise<T | undefined> {
  const answer = await port.requestChoice({
    id: crypto.randomUUID(),
    title,
    detail,
    choices: [...choices],
  });
  return choices.find((choice) => choice.value === answer)?.value;
}

type HowToOpen =
  | typeof EXTERNAL_FILE_TRUST_RESULTS.OPEN_ONCE
  | (typeof EXTERNAL_FILE_TRUST_SCOPES)[keyof typeof EXTERNAL_FILE_TRUST_SCOPES];

function askHowToOpen(
  detail: string,
  isDirectory: boolean,
  context: ExternalFileTrustContext
): Promise<HowToOpen | undefined> {
  const choices: Array<{ value: HowToOpen; label: string }> = [];
  // First, because trusting every per-session scratch folder piles up settings.
  if (context.allowOpenOnce && !isDirectory)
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
  return askChoice(context.port, "Open external file", detail, choices);
}

/** Offer `folder` and every folder above it. */
function askWhichFolder(
  folder: string,
  port: UserInteractionPort
): Promise<string | undefined> {
  const folders = [folder];
  for (let current = folder; current !== path.dirname(current);) {
    current = path.dirname(current);
    folders.push(current);
  }
  return askChoice(
    port,
    "Choose a folder",
    agentAccessText(),
    folders.map((value) => ({ value, label: displayPath(value) }))
  );
}

/** A filesystem root, the home folder, or a folder that contains it. */
function isSensitiveFolder(folder: string): boolean {
  return (
    folder === path.parse(folder).root ||
    isPathWithinDirectory(realpathOrSelf(os.homedir()), folder)
  );
}

async function confirmTrust(
  folder: string,
  port: UserInteractionPort
): Promise<boolean> {
  const { CANCEL, CONFIRM } = EXTERNAL_FILE_TRUST_WARNING_ANSWERS;
  const answer = await askChoice(
    port,
    "Trust a sensitive folder?",
    `ctrlyoke will be able to open everything in ${displayPath(folder)}, and the browser dashboard will be able to edit it.\n${agentAccessText()}`,
    [
      { value: CANCEL, label: "Cancel" },
      { value: CONFIRM, label: "Trust this folder" },
    ]
  );
  return answer === CONFIRM;
}

async function trustFolder(
  folder: string,
  scope: (typeof EXTERNAL_FILE_TRUST_SCOPES)[keyof typeof EXTERNAL_FILE_TRUST_SCOPES],
  {
    workspaceRoot,
    trustStore = externalRootsTrustStore,
  }: ExternalFileTrustContext
): Promise<void> {
  if (scope === EXTERNAL_FILE_TRUST_SCOPES.USER) {
    await ConfigurationUtils.addUserAllowedExternalFileRoot(folder);
    return;
  }
  // The workspace choice is only offered when there is a workspace.
  if (!workspaceRoot) return;
  await ConfigurationUtils.addWorkspaceAllowedExternalFileRoot(folder);
  await trustStore.setDecisions(
    ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot),
    [folder],
    TRUST_DECISIONS.ALLOW
  );
}

/** What trusting a folder means for agents, which the default decides. */
function agentAccessText(): string {
  return ConfigurationUtils.areTrustedFoldersSharedWithAgents()
    ? "Workflows that inherit trusted folders give it to their agents too."
    : "Agents don't get this folder.";
}

function displayPath(value: string): string {
  return escapeUntrustedDisplayText(value, { escapeNewlines: true });
}

/** The real path, plus the link that was followed to reach it. */
function trustTargetDetail(candidate: string, real: string): string {
  const asked = path.resolve(candidate);
  return asked === real
    ? displayPath(real)
    : `Link path: ${displayPath(asked)}\nReal path: ${displayPath(real)}`;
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
