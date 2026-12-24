import * as path from "path";
import * as fs from "fs/promises";
import * as fsSync from "fs";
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
import { resolveExternalRealPath } from "../utils/ExternalFileAccess";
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
  const realPath = resolveExternalRealPath(path.resolve(candidatePath));
  const isDirectory = await isExistingDirectory(realPath);

  const choice = await askHowToOpen(
    trustTargetDetail(candidatePath, realPath),
    isDirectory,
    context
  );
  if (!choice) return DENIED;
  if (choice === OPEN_ONCE) return OPEN_ONCE;

  const folder = await askWhichFolder(
    isDirectory ? realPath : path.dirname(realPath),
    agentAccessText(),
    context.port
  );
  if (!folder) return DENIED;
  if (
    isSensitiveFolder(folder) &&
    !(await confirmTrust(
      folder,
      (shown) =>
        `ctrlyoke will be able to open everything in ${shown}, and the browser dashboard will be able to edit it.\n${agentAccessText()}`,
      context.port
    ))
  )
    return DENIED;
  await trustFolder(folder, choice, context);
  return TRUSTED;
}

/** Who to give an outside folder to, so that agents get it. */
export interface AgentFolderOffer {
  port: UserInteractionPort;
  /** Add the folder to the default agent list. */
  byDefault?: {
    /** The list is the workspace's own, not the user's. */
    workspaceList: boolean;
    give(folder: string): Promise<void>;
  };
  /** Add the folder to the workflow's list. */
  toWorkflow?: (folder: string) => Promise<void>;
}

/**
 * The "Add … to prompt" offer for a file in a folder that agents don't get.
 * Resolves to whether a folder was given to them.
 */
export async function offerAgentFolder(
  candidatePath: string,
  { port, byDefault, toWorkflow }: AgentFolderOffer
): Promise<boolean> {
  if (!ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks()) return false;
  const choices: Array<{ value: AgentFolderChoice; label: string }> = [];
  if (byDefault)
    choices.push({
      value: AGENT_FOLDER_CHOICES.DEFAULT,
      label: byDefault.workspaceList
        ? "Give agents this folder by default (in this workspace)"
        : "Give agents this folder by default",
    });
  if (toWorkflow)
    choices.push({
      value: AGENT_FOLDER_CHOICES.WORKFLOW,
      label: "Give this workflow the folder",
    });
  if (choices.length === 0) return false;

  const realPath = resolveExternalRealPath(path.resolve(candidatePath));
  const choice = await askChoice(
    port,
    "Add outside file to prompt",
    `${trustTargetDetail(candidatePath, realPath)}\nAgents need its folder to read it.`,
    choices
  );
  if (!choice) return false;
  const give =
    choice === AGENT_FOLDER_CHOICES.DEFAULT ? byDefault?.give : toWorkflow;
  if (!give) return false;

  const folder = await askWhichFolder(
    (await isExistingDirectory(realPath)) ? realPath : path.dirname(realPath),
    "Agents get the folder you choose.",
    port
  );
  if (!folder) return false;
  if (
    isSensitiveFolder(folder) &&
    !(await confirmTrust(
      folder,
      (shown) =>
        choice === AGENT_FOLDER_CHOICES.DEFAULT
          ? `Agents will get everything in ${shown} by default. ctrlyoke will also be able to open it, and the browser dashboard will be able to edit it.`
          : `This workflow's agents will get everything in ${shown}.`,
      port
    ))
  )
    return false;
  await give(folder);
  return true;
}

const AGENT_FOLDER_CHOICES = {
  DEFAULT: "agent-default",
  WORKFLOW: "agent-workflow",
} as const;

type AgentFolderChoice =
  (typeof AGENT_FOLDER_CHOICES)[keyof typeof AGENT_FOLDER_CHOICES];

function isExistingDirectory(target: string): Promise<boolean> {
  return fs.stat(target).then(
    (stat) => stat.isDirectory(),
    () => false
  );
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

function folderAndAncestors(folder: string): string[] {
  const parent = path.dirname(folder);
  return parent === folder ? [folder] : [folder, ...folderAndAncestors(parent)];
}

/** Offer `folder` and every folder above it. */
function askWhichFolder(
  folder: string,
  detail: string,
  port: UserInteractionPort
): Promise<string | undefined> {
  return askChoice(
    port,
    "Choose a folder",
    detail,
    folderAndAncestors(folder).map((value) => ({
      value,
      label: displayPath(value),
    }))
  );
}

/**
 * A filesystem root, the home folder, or a folder that contains it, in any
 * spelling: a file system can ignore case, and macOS also has every folder
 * under `/System/Volumes/Data`.
 */
function isSensitiveFolder(folder: string): boolean {
  const home = realpathOrSelf(os.homedir());
  if (folder === path.parse(folder).root || isPathWithinDirectory(home, folder))
    return true;
  const identity = folderIdentity(folder);
  return (
    identity !== undefined &&
    folderAndAncestors(home).some(
      (ancestor) => folderIdentity(ancestor) === identity
    )
  );
}

/** Equal for two spellings of one folder; `undefined` when it can't be read. */
function folderIdentity(folder: string): string | undefined {
  try {
    // Inode numbers are not dependable on Windows.
    if (process.platform === "win32") return fsSync.realpathSync.native(folder);
    const { dev, ino } = fsSync.statSync(folder);
    return `${dev}:${ino}`;
  } catch {
    return undefined;
  }
}

async function confirmTrust(
  folder: string,
  describe: (shownFolder: string) => string,
  port: UserInteractionPort
): Promise<boolean> {
  const { CANCEL, CONFIRM } = EXTERNAL_FILE_TRUST_WARNING_ANSWERS;
  const answer = await askChoice(
    port,
    "Trust a sensitive folder?",
    describe(displayPath(folder)),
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
