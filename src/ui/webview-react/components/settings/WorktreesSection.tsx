import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
  WorktreeManagementEntry,
} from "@root/types/WebviewMessageTypes";
import {
  MESSAGE_TYPES,
  SETTING_SCOPES,
  WORKTREE_MODES,
  WORKTREE_LIFECYCLE_OWNERS,
  WORKTREE_UI_STATUSES,
  WORKTREE_MANAGEMENT_ACTIONS,
  USER_FEEDBACK_SEVERITY,
  DASHBOARD_HOST_CAPABILITIES,
} from "@root/types/DashboardConstants";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { LocalTextInput } from "../shared/LocalInputs";
import { SettingInputRow } from "../shared/SettingInputRow";
import { ConfirmDeleteOperationModal } from "../shared/ConfirmDeleteOperationModal";
import { ResetConfirmModal } from "../shared/ResetConfirmModal";
import {
  SCM_GRAPH_TRUNK_COLOR_CLASS,
  scmGraphBranchColorClass,
} from "@utils/scmStatus";
import { WorktreeGitStatus } from "./WorktreeGitStatus";
import { settingsSearchSection } from "./settingsSearchAnchors";
import { slugifyWorktreeName } from "@root/utils/WorktreeNameUtils";
import {
  isPullRequestWorktree,
  stripWorktreeDirectoryHashSuffix,
} from "@utils/worktreeStatus";
import {
  ActionButton,
  actionFeedbackDurationMs,
  type ActionFeedback,
} from "../shared/ActionButton";

const CONFIRMATION_VARIANTS = {
  DELETE: "delete",
  RESET: "reset",
} as const;

type ConfirmationVariant =
  (typeof CONFIRMATION_VARIANTS)[keyof typeof CONFIRMATION_VARIANTS];

const EXIT_TERMINAL_TITLE =
  "Sends the harness its exit keystroke (Ctrl+C) so the TUI quits, then ends the process. The session stays resumable.";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

let requestIdCounter = 0;
function generateRequestId(key: string): string {
  requestIdCounter += 1;
  return `${key}:${Date.now()}:${requestIdCounter}`;
}

/**
 * A destructive/recoverable action awaiting user confirmation, rendered via
 * `ConfirmDeleteOperationModal`/`ResetConfirmModal`. `window.confirm` is not usable
 * here: VS Code's webview iframe sandbox omits `allow-modals`, so native
 * `confirm()` calls resolve to `false` immediately with no dialog shown —
 * every confirm-gated button silently no-op'd instead of prompting.
 */
interface PendingConfirmRequest {
  variant: ConfirmationVariant;
  title: string;
  message: string;
  detail?: string;
  confirmLabel?: string;
  onConfirm: () => void;
}

type RequestConfirm = (request: PendingConfirmRequest) => void;

/**
 * Tracks the round trip for worktree management buttons: a click marks a key
 * "pending" (spinner, disabled), and once the extension's reply lands in
 * `settingsStore.worktreeActionResults` (correlated by requestId), the button
 * flashes success/error text below itself and clears after a delay.
 * `begin(key, count)` supports fan-out actions like bulk cleanup, which fire
 * one request per branch but resolve as a single button state.
 */
function useWorktreeActionFeedback() {
  const results = useSettingsStore((state) => state.worktreeActionResults);
  const clearResult = useSettingsStore(
    (state) => state.clearWorktreeActionResult
  );
  const [pending, setPending] = useState<Record<string, string[]>>({});
  const [feedback, setFeedback] = useState<Record<string, ActionFeedback>>({});
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    for (const [key, requestIds] of Object.entries(pending)) {
      const collected = requestIds.map((id) => results[id]);
      if (collected.some((result) => !result)) continue;

      const resolved = collected as { success: boolean; message: string }[];
      const succeeded = resolved.filter((result) => result.success).length;
      const success = succeeded === resolved.length;
      const message =
        resolved.length === 1
          ? resolved[0].message
          : success
            ? `${succeeded} of ${resolved.length} succeeded.`
            : `${succeeded} of ${resolved.length} succeeded — ${resolved
                .filter((result) => !result.success)
                .map((result) => result.message)
                .join(" ")}`;

      const result: ActionFeedback = {
        status: success
          ? USER_FEEDBACK_SEVERITY.SUCCESS
          : USER_FEEDBACK_SEVERITY.ERROR,
        message,
      };
      setFeedback((prev) => ({ ...prev, [key]: result }));
      setPending((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      for (const id of requestIds) clearResult(id);

      clearTimeout(timersRef.current[key]);
      timersRef.current[key] = setTimeout(
        () =>
          setFeedback((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          }),
        actionFeedbackDurationMs(result)
      );
    }
  }, [results, pending, clearResult]);

  useEffect(
    () => () => {
      for (const timer of Object.values(timersRef.current)) clearTimeout(timer);
    },
    []
  );

  const begin = useCallback((key: string, count = 1): string[] => {
    const requestIds = Array.from({ length: count }, () =>
      generateRequestId(key)
    );
    clearTimeout(timersRef.current[key]);
    setPending((prev) => ({ ...prev, [key]: requestIds }));
    setFeedback((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    return requestIds;
  }, []);

  const isPending = useCallback((key: string) => key in pending, [pending]);
  const getFeedback = useCallback(
    (key: string): ActionFeedback | undefined => feedback[key],
    [feedback]
  );

  return { begin, isPending, getFeedback };
}

type WorktreeActionFeedback = ReturnType<typeof useWorktreeActionFeedback>;

function sendAction(
  vscode: ReturnType<typeof useVsCodeApi>,
  action: string,
  requestId: string,
  entry?: WorktreeManagementEntry,
  confirmed = false
): void {
  vscode.postMessage({
    type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION,
    action,
    requestId,
    ...(entry?.worktreePath ? { worktreePath: entry.worktreePath } : {}),
    ...(entry?.branchName ? { branchName: entry.branchName } : {}),
    confirmed,
  });
}

function normalizeWorktreePath(value: string): string {
  return value.replace(/\\/g, "/").toLowerCase().replace(/\/$/, "");
}

function isSourceCheckoutEntry(
  entry: WorktreeManagementEntry,
  sourceCheckoutRoot?: string
): boolean {
  return (
    !!sourceCheckoutRoot &&
    normalizeWorktreePath(entry.worktreePath) ===
      normalizeWorktreePath(sourceCheckoutRoot)
  );
}

/** Shared by the per-row Sync button and the section-level Sync All orchestrator. */
function isSyncEligible(
  entry: WorktreeManagementEntry,
  sourceCheckoutRoot?: string,
  sourceCheckoutBranch?: string | null,
  sourceCheckoutUpstream?: string
): boolean {
  return (
    entry.ownership === WORKTREE_LIFECYCLE_OWNERS.USER &&
    !isSourceCheckoutEntry(entry, sourceCheckoutRoot) &&
    !isPullRequestWorktree(
      entry,
      sourceCheckoutBranch,
      sourceCheckoutUpstream
    ) &&
    !entry.inUse &&
    !entry.stale &&
    !!entry.branchName &&
    entry.branchState === WORKTREE_UI_STATUSES.BRANCH_PRESENT
  );
}

/**
 * Workflow keys of the finished runs whose open harness terminal is the only
 * thing keeping `entry` reserved — empty when any owner is still executing
 * (or lives in another window, where terminals are not visible).
 */
function openTerminalHoldWorkflowKeys(
  entry: WorktreeManagementEntry
): string[] {
  if (
    !entry.inUse ||
    !entry.leaseOwners.length ||
    !entry.leaseOwners.every((owner) => owner.heldByOpenTerminal)
  ) {
    return [];
  }
  return [
    ...new Set(entry.leaseOwners.map((owner) => owner.lease.workflowKey)),
  ];
}

function exitIdleTerminals(
  vscode: ReturnType<typeof useVsCodeApi>,
  workflowKeys: string[],
  requestIds: string[]
): void {
  workflowKeys.forEach((workflowKey, index) =>
    vscode.postMessage({
      type: MESSAGE_TYPES.EXIT_IDLE_TERMINALS,
      workflowKey,
      requestId: requestIds[index],
    })
  );
}

function worktreeRowKey(worktreePath: string, suffix: string): string {
  return `${worktreePath}::${suffix}`;
}

/**
 * Resolves once `requestId`'s result lands in `settingsStore.worktreeActionResults`.
 * Deliberately does not clear the result — `useWorktreeActionFeedback`'s own
 * effect (driven by a `begin()` call with the same requestId) owns that, so a
 * caller here can ride the same round trip a row's own button already tracks.
 */
function waitForWorktreeResult(
  requestId: string
): Promise<{ success: boolean; message: string }> {
  const existing = useSettingsStore.getState().worktreeActionResults[requestId];
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve) => {
    const unsubscribe = useSettingsStore.subscribe((state) => {
      const result = state.worktreeActionResults[requestId];
      if (result) {
        unsubscribe();
        resolve(result);
      }
    });
  });
}

/** Machine-level checkout placement settings and explicit worktree management. */
export function WorktreesSection({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const vscode = useVsCodeApi();
  const management = useSettingsStore((state) => state.worktreeManagement);
  const confirmDeleteOperations = useSettingsStore(
    (state) => state.globalSettings.confirmDeleteOperations
  );
  const confirmResetOperations = useSettingsStore(
    (state) => state.globalSettings.confirmResetOperations
  );
  const feedback = useWorktreeActionFeedback();
  const [pendingConfirm, setPendingConfirm] =
    useState<PendingConfirmRequest | null>(null);
  const [selectedBranches, setSelectedBranches] = useState<string[]>([]);
  const [syncAllPending, setSyncAllPending] = useState(false);
  const [syncAllFeedback, setSyncAllFeedback] = useState<
    ActionFeedback | undefined
  >(undefined);
  const syncAllTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  useEffect(() => () => clearTimeout(syncAllTimerRef.current), []);
  const sources = settings.sources as Record<string, SettingSource>;
  const configuredRoot = settings.settings.worktrees.root.trim();
  const userScopeOnly = activeScope === SETTING_SCOPES.WORKSPACE;
  const effectiveRoot =
    management?.resolvedRoot ??
    (configuredRoot || "Automatic repository worktree root");
  const effectiveTier = configuredRoot
    ? "User-configured root"
    : "Automatic: repository sibling, then user fallback";

  useEffect(() => {
    vscode.postMessage({
      type: MESSAGE_TYPES.REQUEST_WORKTREE_MANAGEMENT_STATE,
    });
  }, [vscode]);

  const safeBranches = useMemo(
    () =>
      (management?.entries ?? [])
        .filter((entry) => entry.branchCleanupEligible && entry.branchName)
        .map((entry) => entry.branchName!),
    [management]
  );

  useEffect(() => {
    setSelectedBranches(safeBranches);
  }, [safeBranches]);

  const refresh = () => {
    const [requestId] = feedback.begin("refresh");
    vscode.postMessage({
      type: MESSAGE_TYPES.REQUEST_WORKTREE_MANAGEMENT_STATE,
      refresh: true,
      requestId,
    });
  };

  const bulkCleanup = () => {
    const targets = selectedBranches
      .map((branchName) =>
        management?.entries.find(
          (candidate) => candidate.branchName === branchName
        )
      )
      .filter((entry): entry is WorktreeManagementEntry => Boolean(entry));
    if (!targets.length) return;
    const requestIds = feedback.begin("bulk-cleanup", targets.length);
    targets.forEach((entry, index) =>
      sendAction(
        vscode,
        WORKTREE_MANAGEMENT_ACTIONS.CLEANUP_BRANCH,
        requestIds[index],
        entry
      )
    );
  };

  const prune = () => {
    const [requestId] = feedback.begin("prune");
    sendAction(
      vscode,
      WORKTREE_MANAGEMENT_ACTIONS.PRUNE,
      requestId,
      undefined,
      true
    );
  };

  // The source checkout takes the commit graph's mainline color; every other
  // worktree takes the next color of the graph's branch rotation, so rows
  // stay distinguishable at a glance.
  const branchColorClasses = useMemo(() => {
    let colorIndex = 0;
    return (management?.entries ?? []).map((entry) =>
      isSourceCheckoutEntry(entry, management?.sourceCheckoutRoot)
        ? SCM_GRAPH_TRUNK_COLOR_CLASS.local
        : scmGraphBranchColorClass(++colorIndex)
    );
  }, [management]);

  const syncEligibleEntries = useMemo(
    () =>
      (management?.entries ?? []).filter((entry) =>
        isSyncEligible(
          entry,
          management?.sourceCheckoutRoot,
          management?.sourceCheckoutBranch,
          management?.sourceCheckoutUpstream
        )
      ),
    [management]
  );

  const terminalHeldEntryCount = useMemo(
    () =>
      (management?.entries ?? []).filter(
        (entry) => openTerminalHoldWorkflowKeys(entry).length > 0
      ).length,
    [management]
  );

  const exitHoldingTerminals = () => {
    const workflowKeys = [
      ...new Set(
        (management?.entries ?? []).flatMap(openTerminalHoldWorkflowKeys)
      ),
    ];
    if (!workflowKeys.length) return;
    exitIdleTerminals(
      vscode,
      workflowKeys,
      feedback.begin("exit-holding-terminals", workflowKeys.length)
    );
  };

  /**
   * Merging branch-into-source then source-into-branch for each eligible
   * branch (in display order) leaves earlier branches missing changes from
   * branches synced after them — the source only picks up branch N's
   * changes once branch N runs. A second pass over every branch except the
   * last, walked in reverse, is then a no-op merge-into-source (already a
   * subset) plus a real source-into-branch that picks up everything: after
   * the forward pass the source already holds every branch's changes, so
   * one reverse pass is provably sufficient regardless of branch count.
   */
  const doSyncAll = async () => {
    if (!management) return;
    const sourceCheckoutRoot = management.sourceCheckoutRoot;
    const order = management.entries
      .filter((entry) =>
        isSyncEligible(
          entry,
          sourceCheckoutRoot,
          management.sourceCheckoutBranch,
          management.sourceCheckoutUpstream
        )
      )
      .map((entry) => entry.worktreePath);
    if (!order.length) return;
    const sequence =
      order.length > 1
        ? [...order, ...[...order].slice(0, -1).reverse()]
        : order;

    setSyncAllPending(true);
    setSyncAllFeedback(undefined);
    clearTimeout(syncAllTimerRef.current);

    // The sequence visits most branches twice, so outcomes are tallied per
    // branch (keyed by worktree path): a branch counts as synced only if every
    // one of its sync steps succeeded, and is reported once with its first
    // failure.
    const failureByWorktree = new Map<string, string | undefined>();

    for (const worktreePath of sequence) {
      const latest = useSettingsStore.getState().worktreeManagement;
      const entry = latest?.entries.find(
        (candidate) => candidate.worktreePath === worktreePath
      );
      if (
        !entry ||
        !isSyncEligible(
          entry,
          latest?.sourceCheckoutRoot,
          latest?.sourceCheckoutBranch,
          latest?.sourceCheckoutUpstream
        )
      ) {
        continue;
      }
      const [requestId] = feedback.begin(worktreeRowKey(worktreePath, "sync"));
      vscode.postMessage({
        type: MESSAGE_TYPES.SYNC_NAMED_WORKTREE,
        worktreePath,
        requestId,
      });
      const result = await waitForWorktreeResult(requestId);
      const priorFailure = failureByWorktree.get(worktreePath);
      failureByWorktree.set(
        worktreePath,
        priorFailure ??
          (result.success
            ? undefined
            : `"${entry.branchName ?? worktreePath}": ${result.message}`)
      );
    }

    setSyncAllPending(false);
    const attempted = failureByWorktree.size;
    const failures = [...failureByWorktree.values()].filter(
      (failure): failure is string => failure !== undefined
    );
    const succeeded = attempted - failures.length;
    const success = failures.length === 0;
    const message =
      attempted === 0
        ? "Nothing to sync."
        : success
          ? `Synced ${succeeded} of ${attempted} branch${attempted === 1 ? "" : "es"}.`
          : `Synced ${succeeded} of ${attempted} — ${failures.join(" ")}`;
    const syncAllResult: ActionFeedback = {
      status: success
        ? USER_FEEDBACK_SEVERITY.SUCCESS
        : USER_FEEDBACK_SEVERITY.ERROR,
      message,
    };
    setSyncAllFeedback(syncAllResult);
    syncAllTimerRef.current = setTimeout(
      () => setSyncAllFeedback(undefined),
      actionFeedbackDurationMs(syncAllResult)
    );
  };

  const syncAll = () => {
    if (!syncEligibleEntries.length) return;
    if (!confirmResetOperations) {
      void doSyncAll();
      return;
    }
    setPendingConfirm({
      variant: CONFIRMATION_VARIANTS.RESET,
      title: "Sync All Worktrees",
      message: `Sync all ${syncEligibleEntries.length} worktree${
        syncEligibleEntries.length === 1 ? "" : "s"
      } with "${management?.sourceCheckoutBranch ?? "the source checkout"}"?`,
      detail:
        "Each branch merges into the source checkout, then the source checkout merges back into it, in order — then the same runs in reverse (skipping the last branch) so earlier branches pick up changes from later ones. A branch that can't merge cleanly is skipped and reported; the rest still run.",
      confirmLabel: "Sync All",
      onConfirm: doSyncAll,
    });
  };

  return (
    <div className="space-y-4" {...settingsSearchSection("worktrees.manage")}>
      <p className="text-xs text-description-fg">
        Worktree directories are shared machine configuration. The resolver
        tries a configured root first, then the repository sibling, then the
        user fallback when the earlier location is unavailable.
      </p>

      <SettingInputRow
        settingKey="worktrees.root"
        id="worktrees-root"
        sources={sources}
        onReset={onReset}
        activeScope={activeScope}
      >
        <LocalTextInput
          id="worktrees-root"
          value={settings.settings.worktrees.root}
          onCommit={(value) => onUpdate("worktrees.root", value)}
          disabled={userScopeOnly}
          placeholder="Automatic"
          className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border disabled:opacity-60 disabled:cursor-not-allowed"
        />
        {userScopeOnly && (
          <p className="text-xs text-warning-fg mt-1" role="note">
            Worktree root is user-scoped and cannot be changed from workspace
            scope. Switch the scope selector to User to edit it.
          </p>
        )}
      </SettingInputRow>

      <div className="border-t border-panel-border pt-4">
        <div className="flex items-center gap-1.5 mb-1">
          <span className="text-xs text-description-fg">Effective root</span>
          <span
            className="text-xxs text-description-fg"
            data-settings-search-ignore
          >
            ({effectiveTier})
          </span>
        </div>
        <div
          id="worktrees-effective-root"
          role="status"
          data-settings-search-ignore
          className="w-full rounded-sm border border-input-border bg-input-bg px-2 py-1 text-sm text-description-fg font-mono break-all"
        >
          {effectiveRoot}
        </div>
      </div>

      <section
        aria-labelledby="manage-worktrees-heading"
        className="border-t border-panel-border pt-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 basis-48">
            <h4
              id="manage-worktrees-heading"
              className="text-sm font-semibold text-foreground"
            >
              Manage Worktrees
            </h4>
            <p className="text-xs text-description-fg">
              Ownership, leases, branches, and retention actions.
            </p>
            {terminalHeldEntryCount > 0 && (
              <p className="mt-1 text-xs text-warning-fg" role="note">
                {terminalHeldEntryCount === 1
                  ? "1 worktree is"
                  : `${terminalHeldEntryCount} worktrees are`}{" "}
                reserved only by a finished workflow&apos;s open terminal, so
                Sync All skips {terminalHeldEntryCount === 1 ? "it" : "them"}.
                Exit those terminals to sync.
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-start gap-2">
            {terminalHeldEntryCount > 0 && (
              <ActionButton
                label="Exit holding terminals"
                pendingLabel="Exiting terminals…"
                title={EXIT_TERMINAL_TITLE}
                pending={feedback.isPending("exit-holding-terminals")}
                feedback={feedback.getFeedback("exit-holding-terminals")}
                onClick={exitHoldingTerminals}
              />
            )}
            <ActionButton
              label={`Sync All with ${management?.sourceCheckoutBranch ?? "checkout"}`}
              pendingLabel="Syncing all…"
              disabled={!syncEligibleEntries.length}
              pending={syncAllPending}
              feedback={syncAllFeedback}
              onClick={syncAll}
            />
            <ActionButton
              label="Refresh"
              pendingLabel="Refreshing…"
              pending={feedback.isPending("refresh")}
              feedback={feedback.getFeedback("refresh")}
              onClick={refresh}
            />
          </div>
        </div>

        {management?.entries.length ? (
          <div className="mt-3 space-y-2">
            {management.entries.map((entry, index) => (
              <WorktreeRow
                key={`${entry.worktreePath}:${entry.branchName ?? "detached"}`}
                entry={entry}
                branchColorClass={branchColorClasses[index]}
                vscode={vscode}
                feedback={feedback}
                confirmDeleteOperations={confirmDeleteOperations}
                confirmResetOperations={confirmResetOperations}
                requestConfirm={setPendingConfirm}
                sourceCheckoutRoot={management.sourceCheckoutRoot}
                sourceCheckoutBranch={management.sourceCheckoutBranch}
                sourceCheckoutUpstream={management.sourceCheckoutUpstream}
              />
            ))}
          </div>
        ) : (
          <p className="mt-3 text-xs text-description-fg">
            No linked worktrees were discovered.
          </p>
        )}

        <div className="mt-3 flex flex-wrap gap-2">
          <ActionButton
            label={`Clean up safe merged branches (${selectedBranches.length})`}
            pendingLabel="Cleaning up…"
            disabled={!selectedBranches.length}
            pending={feedback.isPending("bulk-cleanup")}
            feedback={feedback.getFeedback("bulk-cleanup")}
            onClick={bulkCleanup}
          />
          <ActionButton
            label="Prune stale Git entries"
            pendingLabel="Pruning…"
            pending={feedback.isPending("prune")}
            feedback={feedback.getFeedback("prune")}
            onClick={prune}
          />
        </div>
        <p className="mt-2 text-xs text-description-fg">
          Safe cleanup preselects only ctrlyoke-owned, inactive branches proven
          merged into their recorded target. Squash and rebase merges stay
          explicit.
        </p>
      </section>

      <ConfirmDeleteOperationModal
        isOpen={pendingConfirm?.variant === CONFIRMATION_VARIANTS.DELETE}
        onCancel={() => setPendingConfirm(null)}
        onConfirm={() => {
          const request = pendingConfirm;
          setPendingConfirm(null);
          request?.onConfirm();
        }}
        title={
          pendingConfirm?.variant === CONFIRMATION_VARIANTS.DELETE
            ? pendingConfirm.title
            : ""
        }
        message={
          pendingConfirm?.variant === CONFIRMATION_VARIANTS.DELETE
            ? pendingConfirm.message
            : ""
        }
        detail={
          pendingConfirm?.variant === CONFIRMATION_VARIANTS.DELETE
            ? pendingConfirm.detail
            : undefined
        }
      />
      <ResetConfirmModal
        isOpen={pendingConfirm?.variant === CONFIRMATION_VARIANTS.RESET}
        onCancel={() => setPendingConfirm(null)}
        onConfirm={() => {
          const request = pendingConfirm;
          setPendingConfirm(null);
          request?.onConfirm();
        }}
        title={
          pendingConfirm?.variant === CONFIRMATION_VARIANTS.RESET
            ? pendingConfirm.title
            : ""
        }
        message={
          pendingConfirm?.variant === CONFIRMATION_VARIANTS.RESET
            ? pendingConfirm.message
            : ""
        }
        detail={
          pendingConfirm?.variant === CONFIRMATION_VARIANTS.RESET
            ? pendingConfirm.detail
            : undefined
        }
        confirmLabel={
          pendingConfirm?.variant === CONFIRMATION_VARIANTS.RESET
            ? pendingConfirm.confirmLabel
            : undefined
        }
      />
    </div>
  );
}

function WorktreeRow({
  entry,
  branchColorClass,
  vscode,
  feedback,
  confirmDeleteOperations,
  confirmResetOperations,
  requestConfirm,
  sourceCheckoutRoot,
  sourceCheckoutBranch,
  sourceCheckoutUpstream,
}: {
  entry: WorktreeManagementEntry;
  branchColorClass: string;
  vscode: ReturnType<typeof useVsCodeApi>;
  feedback: WorktreeActionFeedback;
  confirmDeleteOperations: boolean;
  confirmResetOperations: boolean;
  requestConfirm: RequestConfirm;
  sourceCheckoutRoot?: string;
  sourceCheckoutBranch?: string | null;
  sourceCheckoutUpstream?: string;
}) {
  const canOpenWorktreeOwner = useUiStore((state) =>
    state.hostCapabilities.includes(
      DASHBOARD_HOST_CAPABILITIES.openFolderWindow
    )
  );
  const rowKey = (suffix: string) => worktreeRowKey(entry.worktreePath, suffix);
  const terminalHoldWorkflowKeys = openTerminalHoldWorkflowKeys(entry);
  const heldOnlyByOpenTerminal = terminalHoldWorkflowKeys.length > 0;
  const leaseOwnerList = entry.leaseOwners
    .map((item) => `${item.lease.workflowKey}/${item.lease.runRef}`)
    .join(", ");
  const owner = heldOnlyByOpenTerminal
    ? `Held by open terminal — ${leaseOwnerList}`
    : entry.inUse
      ? `In use — ${leaseOwnerList}`
      : entry.ownership === WORKTREE_MODES.MANAGED
        ? "ctrlyoke-owned"
        : "user-owned";
  const exitTerminal = () =>
    exitIdleTerminals(
      vscode,
      terminalHoldWorkflowKeys,
      feedback.begin(rowKey("exit-terminal"), terminalHoldWorkflowKeys.length)
    );
  const retry = () => {
    const [requestId] = feedback.begin(rowKey("retry"));
    vscode.postMessage({
      type: MESSAGE_TYPES.REQUEST_WORKTREE_MANAGEMENT_STATE,
      refresh: true,
      requestId,
    });
  };
  const doRemove = () => {
    const [requestId] = feedback.begin(rowKey("remove"));
    sendAction(
      vscode,
      WORKTREE_MANAGEMENT_ACTIONS.REMOVE,
      requestId,
      entry,
      true
    );
  };
  const remove = () => {
    if (!confirmDeleteOperations) {
      doRemove();
      return;
    }
    requestConfirm({
      variant: CONFIRMATION_VARIANTS.DELETE,
      title: "Remove Worktree",
      message: `Remove worktree "${entry.worktreePath}"?`,
      onConfirm: doRemove,
    });
  };
  const doForceRemove = () => {
    const [requestId] = feedback.begin(rowKey("force-remove"));
    sendAction(
      vscode,
      WORKTREE_MANAGEMENT_ACTIONS.FORCE_REMOVE,
      requestId,
      entry,
      true
    );
  };
  const forceRemove = () => {
    if (!confirmDeleteOperations) {
      doForceRemove();
      return;
    }
    requestConfirm({
      variant: CONFIRMATION_VARIANTS.DELETE,
      title: "Force Remove Worktree",
      message: `Force remove worktree "${entry.worktreePath}"?`,
      detail: "Uncommitted work in this worktree may be lost.",
      onConfirm: doForceRemove,
    });
  };
  const cleanupBranch = (confirmed: boolean) => {
    const [requestId] = feedback.begin(rowKey("cleanup-branch"));
    sendAction(
      vscode,
      WORKTREE_MANAGEMENT_ACTIONS.CLEANUP_BRANCH,
      requestId,
      entry,
      confirmed
    );
  };
  const deleteBranchWithConfirm = () => {
    if (!confirmDeleteOperations) {
      cleanupBranch(true);
      return;
    }
    requestConfirm({
      variant: CONFIRMATION_VARIANTS.DELETE,
      title: "Delete Branch",
      message: `Delete branch "${entry.branchName}"?`,
      detail: "This cannot be undone by ctrlyoke.",
      onConfirm: () => cleanupBranch(true),
    });
  };
  const repair = () => {
    const [requestId] = feedback.begin(rowKey("repair"));
    sendAction(vscode, WORKTREE_MANAGEMENT_ACTIONS.REPAIR, requestId, entry);
  };
  const isPr = isPullRequestWorktree(
    entry,
    sourceCheckoutBranch,
    sourceCheckoutUpstream
  );
  const canSync = isSyncEligible(
    entry,
    sourceCheckoutRoot,
    sourceCheckoutBranch,
    sourceCheckoutUpstream
  );
  const doSync = () => {
    const [requestId] = feedback.begin(rowKey("sync"));
    vscode.postMessage({
      type: MESSAGE_TYPES.SYNC_NAMED_WORKTREE,
      worktreePath: entry.worktreePath,
      requestId,
    });
  };
  const sync = () => {
    if (!confirmResetOperations) {
      doSync();
      return;
    }
    requestConfirm({
      variant: CONFIRMATION_VARIANTS.RESET,
      title: "Sync Worktree",
      message: `Sync "${entry.branchName}" with "${sourceCheckoutBranch ?? "the source checkout"}"?`,
      detail: `This merges "${entry.branchName}" into "${sourceCheckoutBranch ?? "the checked-out branch"}", then merges that branch back into "${entry.branchName}" — the same two commands you'd otherwise run by hand.`,
      confirmLabel: "Sync",
      onConfirm: doSync,
    });
  };
  const updateFromSource = () => {
    const [requestId] = feedback.begin(rowKey("update-from-source"));
    vscode.postMessage({
      type: MESSAGE_TYPES.UPDATE_NAMED_WORKTREE_FROM_SOURCE,
      worktreePath: entry.worktreePath,
      requestId,
    });
  };
  const directoryName = entry.worktreePath.split(/[\\/]/).pop() ?? "";
  const directoryLabel = stripWorktreeDirectoryHashSuffix(directoryName);
  return (
    <div
      className={`rounded-sm border p-2 text-xs ${entry.inUse ? "border-warning-fg" : "border-panel-border"}`}
    >
      <WorktreeGitStatus
        entry={entry}
        sourceCheckoutBranch={sourceCheckoutBranch}
        sourceCheckoutUpstream={sourceCheckoutUpstream}
        branchColorClass={branchColorClass}
      />
      {entry.branchName &&
        directoryLabel !== entry.branchName &&
        directoryLabel !== slugifyWorktreeName(entry.branchName) && (
          <div className="mt-1 text-xs text-description-fg">
            {directoryLabel} · {entry.branchName}
          </div>
        )}
      <div className="mt-1 font-mono break-all text-foreground">
        {entry.worktreePath}
      </div>
      <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-description-fg">
        <span>Owner: {owner}</span>
        <span>
          Branch: {entry.branchName ?? "detached"} ({entry.branchState})
        </span>
        <span>
          {entry.prunableReason
            ? `Prunable: ${entry.prunableReason}`
            : entry.stale
              ? "Stale admin entry"
              : entry.directoryState === WORKTREE_UI_STATUSES.DIRECTORY_REMOVED
                ? "Directory removed"
                : "Git entry present"}
        </span>
      </div>
      {heldOnlyByOpenTerminal ? (
        <div className="mt-1 text-warning-fg">
          The workflow has finished, but its harness terminal is still open for
          follow-up prompts (Reuse Running Terminal), so ctrlyoke keeps this
          worktree reserved. Exit the terminal to release it for sync and other
          runs.
        </div>
      ) : (
        entry.inUse && (
          <div className="mt-1 text-warning-fg">
            Retry after the owner releases it, or open the owning workspace from
            its run.
          </div>
        )
      )}
      {entry.divergence &&
        entry.divergence.comparisonLabel !== entry.upstream?.label && (
          <div className="mt-1 text-description-fg">
            {entry.branchName} — {entry.divergence.ahead} ahead,{" "}
            {entry.divergence.behind} behind {entry.divergence.comparisonLabel}
          </div>
        )}
      {isPr && (entry.sourceComparison?.behind ?? 0) > 0 && (
        <div className="mt-1 text-description-fg">
          {entry.sourceComparison?.behind} behind {sourceCheckoutBranch}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {heldOnlyByOpenTerminal && (
          <ActionButton
            label="Exit terminal"
            pendingLabel="Exiting…"
            title={EXIT_TERMINAL_TITLE}
            pending={feedback.isPending(rowKey("exit-terminal"))}
            feedback={feedback.getFeedback(rowKey("exit-terminal"))}
            onClick={exitTerminal}
          />
        )}
        {entry.inUse && entry.leaseOwners[0] && (
          <>
            <ActionButton
              label="Retry"
              pendingLabel="Retrying…"
              pending={feedback.isPending(rowKey("retry"))}
              feedback={feedback.getFeedback(rowKey("retry"))}
              onClick={retry}
            />
            {canOpenWorktreeOwner && (
              <button
                type="button"
                className="cy-select-trigger text-xs w-auto"
                onClick={() =>
                  vscode.postMessage({
                    type: MESSAGE_TYPES.OPEN_WORKTREE_OWNER,
                    stateRoot: entry.leaseOwners[0].lease.stateRoot,
                  })
                }
              >
                Open owning workspace
              </button>
            )}
          </>
        )}
        {canSync && (
          <ActionButton
            label={`Sync with ${sourceCheckoutBranch ?? "checkout"}`}
            pendingLabel="Syncing…"
            pending={feedback.isPending(rowKey("sync"))}
            feedback={feedback.getFeedback(rowKey("sync"))}
            onClick={sync}
          />
        )}
        {isPr &&
          entry.ownership === WORKTREE_LIFECYCLE_OWNERS.USER &&
          !entry.inUse &&
          !entry.stale &&
          entry.branchName &&
          entry.branchState === WORKTREE_UI_STATUSES.BRANCH_PRESENT && (
            <ActionButton
              label={`Update from ${sourceCheckoutBranch ?? "source checkout"}`}
              pendingLabel="Updating…"
              pending={feedback.isPending(rowKey("update-from-source"))}
              feedback={feedback.getFeedback(rowKey("update-from-source"))}
              onClick={updateFromSource}
            />
          )}
        {entry.branchCleanupEligible && entry.branchName && (
          <ActionButton
            label="Delete merged branch"
            pendingLabel="Deleting…"
            pending={feedback.isPending(rowKey("cleanup-branch"))}
            feedback={feedback.getFeedback(rowKey("cleanup-branch"))}
            onClick={() => cleanupBranch(false)}
          />
        )}
        {entry.ownership === WORKTREE_MODES.MANAGED &&
          entry.branchName &&
          entry.branchState === WORKTREE_UI_STATUSES.BRANCH_PRESENT &&
          !entry.branchCleanupEligible &&
          !entry.inUse &&
          !entry.stale && (
            <ActionButton
              label="Delete branch…"
              pendingLabel="Deleting…"
              pending={feedback.isPending(rowKey("cleanup-branch"))}
              feedback={feedback.getFeedback(rowKey("cleanup-branch"))}
              onClick={deleteBranchWithConfirm}
            />
          )}
        {entry.ownership === WORKTREE_MODES.MANAGED &&
          entry.directoryState !== WORKTREE_UI_STATUSES.DIRECTORY_REMOVED && (
            <ActionButton
              label="Remove"
              pendingLabel="Removing…"
              disabled={entry.inUse}
              pending={feedback.isPending(rowKey("remove"))}
              feedback={feedback.getFeedback(rowKey("remove"))}
              onClick={remove}
            />
          )}
        {entry.ownership === WORKTREE_MODES.MANAGED &&
          entry.directoryState !== WORKTREE_UI_STATUSES.DIRECTORY_REMOVED && (
            <ActionButton
              label="Force remove"
              pendingLabel="Force removing…"
              disabled={entry.inUse}
              pending={feedback.isPending(rowKey("force-remove"))}
              feedback={feedback.getFeedback(rowKey("force-remove"))}
              onClick={forceRemove}
            />
          )}
        {entry.stale && (
          <ActionButton
            label="Repair entry"
            pendingLabel="Repairing…"
            pending={feedback.isPending(rowKey("repair"))}
            feedback={feedback.getFeedback(rowKey("repair"))}
            onClick={repair}
          />
        )}
      </div>
    </div>
  );
}
