import { useEffect, useLayoutEffect, useRef } from "react";
import {
  HOSTED_TRANSPORT_STATES,
  UPDATE_CHANGELOG_URL,
} from "@root/types/DashboardConstants";
import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_STATUSES,
  type ServerUpdateFailure,
  type ServerUpdateOperation,
} from "@root/types/ServerUpdateTypes";
import { UPDATE_CHECK_STATUSES } from "@root/types/UpdateCheckTypes";
import { useHostedTransportState } from "@hooks/useHostedTransportState";
import { useSettingsStore } from "@store/settingsStore";
import { useUpdateCheckStore } from "@store/updateCheckStore";
import {
  describeFailurePoint,
  describeInstallByHandHint,
  describeOpenTerminals,
  describeRunningWorkflows,
  describeServerProgress,
  getUpdateVersion,
  isActionableUpdate,
  UPDATE_DIALOG_TEXT as TEXT,
} from "@utils/updateDialogText";
import { RESTART_SERVER_STEPS } from "@utils/updateCheckText";
import { Button } from "./Button";
import { CopyButton } from "./CopyButton";
import { Icon } from "./Icon";
import { Modal } from "./Modal";

/** How often the counts of running workflows and terminals are asked again. */
export const UPDATE_COUNTS_REFRESH_MS = 3000;

function InstallCommand({
  command,
  reason,
}: {
  command: string;
  /** Why ctrlyoke can't run it itself. */
  reason?: string;
}) {
  const hint = reason ? describeInstallByHandHint(reason) : undefined;
  return (
    <>
      <div className="flex min-w-0 items-start gap-2 rounded-sm border border-panel-border bg-input-bg p-2">
        {/* A themed background: VS Code paints bare `code` with its own. */}
        <code className="min-w-0 flex-1 whitespace-pre-wrap wrap-break-word bg-input-bg text-foreground">
          {command}
        </code>
        <CopyButton
          text={command}
          label={TEXT.copyCommand}
          className="icon-btn cy-touch-hit shrink-0 p-1"
        />
      </div>
      {hint && <p className="wrap-break-word">{hint}</p>}
    </>
  );
}

function FailureDetails({ failure }: { failure: ServerUpdateFailure }) {
  return (
    <>
      <p className="wrap-break-word">{failure.message}</p>
      <p className="wrap-break-word">
        {failure.serverStopped ? TEXT.serverStopped : TEXT.serverRunning}
      </p>
      {failure.output && (
        <pre
          role="region"
          aria-label={TEXT.outputLabel}
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keyboard must be able to scroll it
          tabIndex={0}
          className="max-h-40 overflow-auto whitespace-pre-wrap wrap-break-word rounded-sm border border-panel-border bg-input-bg p-2 text-xs text-foreground"
        >
          {failure.output}
        </pre>
      )}
      {failure.repairCommand && (
        <>
          <p className="wrap-break-word">{TEXT.fixByHand}</p>
          <InstallCommand
            command={failure.repairCommand}
            reason={failure.message}
          />
          <p className="wrap-break-word">
            After it finishes, {RESTART_SERVER_STEPS}
          </p>
        </>
      )}
    </>
  );
}

/**
 * Updates and restarts `ctrlyoke server`, or says how to do it by hand. What
 * it shows follows the host's state, so every browser shows the same thing.
 * The dialog is the confirmation; closing it stops nothing.
 */
export function UpdateDialog() {
  const isOpen = useUpdateCheckStore((state) => state.dialogOpen);
  const close = useUpdateCheckStore((state) => state.closeDialog);
  const status = useUpdateCheckStore((state) => state.status);
  const serverState = useUpdateCheckStore((state) => state.serverUpdateState);
  const starting = useUpdateCheckStore((state) => state.serverUpdateStarting);
  const details = useUpdateCheckStore((state) => state.serverUpdateDetails);
  const requestDetails = useUpdateCheckStore(
    (state) => state.requestServerUpdateDetails
  );
  const refreshDetails = useUpdateCheckStore(
    (state) => state.refreshServerUpdateDetails
  );
  const start = useUpdateCheckStore((state) => state.startServerUpdate);
  const cancel = useUpdateCheckStore((state) => state.cancelServerUpdateWait);
  const dismiss = useUpdateCheckStore(
    (state) => state.dismissServerUpdateFailure
  );
  // The restart notice covers the page from here, so the dialog gets out.
  const restartAnnounced = useSettingsStore(
    (state) => state.serverRestart !== null
  );
  const connected =
    useHostedTransportState() === HOSTED_TRANSPORT_STATES.CONNECTED;

  const evaluation = status?.evaluation;
  const failure =
    serverState?.status === SERVER_UPDATE_STATUSES.FAILED
      ? serverState
      : undefined;
  const active =
    serverState &&
    serverState.status !== SERVER_UPDATE_STATUSES.IDLE &&
    serverState.status !== SERVER_UPDATE_STATUSES.FAILED
      ? serverState
      : undefined;
  const idle = !failure && !active && !starting;
  const hasContent = !idle || isActionableUpdate(evaluation);
  const open = isOpen && status !== null && hasContent && !restartAnnounced;

  useEffect(() => {
    if (isOpen && (!hasContent || restartAnnounced)) close();
  }, [close, hasContent, isOpen, restartAnnounced]);

  const needsRestartOnly =
    evaluation?.status === UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING;
  const nodeUnsupported =
    evaluation?.status === UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED;
  const operation: ServerUpdateOperation =
    (failure ?? active)?.operation ??
    starting ??
    (needsRestartOnly
      ? SERVER_UPDATE_OPERATIONS.RESTART
      : SERVER_UPDATE_OPERATIONS.UPDATE);
  const updating = operation === SERVER_UPDATE_OPERATIONS.UPDATE;
  // A host without the service never sends a state.
  const oneClickHost = serverState !== null;
  const offering = idle && oneClickHost && !nodeUnsupported;
  const waiting = active?.status === SERVER_UPDATE_STATUSES.WAITING;
  const wantsCounts = open && connected && (offering || waiting);

  // Asked anew each time the offer appears, as the preflight may have changed.
  useEffect(() => {
    if (wantsCounts && offering) requestDetails();
  }, [wantsCounts, offering, operation, requestDetails]);

  useEffect(() => {
    if (!wantsCounts) return;
    if (waiting) refreshDetails();
    const timer = window.setInterval(refreshDetails, UPDATE_COUNTS_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [wantsCounts, waiting, refreshDetails]);

  // A button that goes away takes the focus with it; keep it in the dialog.
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open && document.activeElement === document.body) {
      bodyRef.current?.focus();
    }
  });

  const handleClose = () => {
    if (failure) dismiss();
    close();
  };

  const canOneClick =
    offering &&
    details !== null &&
    (needsRestartOnly ? details.canRestart : details.possible);
  const checkingHost = offering && details === null;
  const byHand = idle && !checkingHost && !canOneClick && !nodeUnsupported;
  const version =
    (failure ?? active)?.version ??
    (evaluation ? getUpdateVersion(evaluation) : null);
  const runningWorkflows = details?.runningWorkflows ?? 0;
  const openTerminals = details?.openTerminals ?? 0;

  const title = failure
    ? updating
      ? TEXT.updateFailedTitle
      : TEXT.restartFailedTitle
    : updating
      ? TEXT.updateTitle
      : TEXT.restartTitle;

  let headline: string | undefined;
  if (failure) headline = describeFailurePoint(failure);
  else if (active) headline = describeServerProgress(active);
  else if (starting) {
    headline = updating ? TEXT.startingUpdate : TEXT.startingRestart;
  } else if (nodeUnsupported) {
    headline = `This version requires Node.js ${evaluation.requiredNodeRange}. Update Node.js first.`;
  } else if (checkingHost) {
    headline = needsRestartOnly ? TEXT.checkingRestart : TEXT.checkingUpdate;
  } else if (canOneClick) {
    headline = needsRestartOnly ? TEXT.offerRestart : TEXT.offerUpdate;
  } else if (needsRestartOnly) {
    headline = `To finish updating, ${RESTART_SERVER_STEPS}`;
  } else if (details && !details.possible) {
    headline = details.reason;
  }
  const spinning = checkingHost || starting !== null || active !== undefined;

  return (
    <Modal
      isOpen={open}
      onClose={handleClose}
      title={title}
      size="sm"
      wrapTitle
      restoreFocusOnClose
      bodyClassName="px-4 py-3 text-sm sm:px-6 sm:py-4"
      footer={
        // Close stays at the start, so a double click on an action can't
        // land on it once the actions are gone.
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mr-auto"
            onClick={handleClose}
          >
            {TEXT.close}
          </Button>
          {waiting && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={cancel}
            >
              {TEXT.cancel}
            </Button>
          )}
          {canOneClick && runningWorkflows > 0 && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => start(operation, true)}
            >
              {updating ? TEXT.updateWhenIdle : TEXT.restartWhenIdle}
            </Button>
          )}
          {canOneClick && (
            <Button
              type="button"
              size="sm"
              onClick={() => start(operation, false)}
            >
              {updating ? TEXT.updateAndRestart : TEXT.restartNow}
            </Button>
          )}
          {failure && (
            // Back to the offer, which says again what a restart would stop.
            <Button type="button" size="sm" onClick={dismiss}>
              {TEXT.tryAgain}
            </Button>
          )}
        </div>
      }
    >
      <div ref={bodyRef} tabIndex={-1} className="space-y-3 outline-hidden">
        {!failure && status && (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
            <dt>Current version:</dt>
            <dd className="font-semibold wrap-break-word">
              {status.runningVersion}
            </dd>
            {version && (
              <>
                <dt>
                  {needsRestartOnly ? "Installed version:" : "New version:"}
                </dt>
                <dd className="font-semibold wrap-break-word">{version}</dd>
              </>
            )}
          </dl>
        )}
        {/* One region for every state, so each change is announced. */}
        <div role="status" aria-atomic="true" className="space-y-2">
          {headline && (
            <p className="flex items-start gap-2">
              {spinning && (
                <Icon
                  name="loading"
                  className="codicon-modifier-spin mt-0.5 shrink-0"
                />
              )}
              <span className="min-w-0 wrap-break-word">{headline}</span>
            </p>
          )}
          {canOneClick && runningWorkflows > 0 && (
            <p className="wrap-break-word text-warning">
              {describeRunningWorkflows(runningWorkflows, operation)}{" "}
              {TEXT.whenIdleHint}
            </p>
          )}
          {(canOneClick || waiting) && openTerminals > 0 && (
            <p className="wrap-break-word text-warning">
              {describeOpenTerminals(openTerminals)}
            </p>
          )}
        </div>
        {(active || starting) && (
          <p className="wrap-break-word text-description-fg">{TEXT.canClose}</p>
        )}
        {failure && <FailureDetails failure={failure} />}
        {idle &&
          evaluation?.status === UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE && (
            <a
              href={UPDATE_CHANGELOG_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-block text-link-fg hover:underline"
            >
              {TEXT.whatsNew}
            </a>
          )}
        {byHand && !needsRestartOnly && version && (
          <>
            <p className="wrap-break-word">{TEXT.runByHand}</p>
            <InstallCommand
              command={`npm install -g ctrlyoke@${version}`}
              reason={details && !details.possible ? details.reason : undefined}
            />
            <p className="wrap-break-word">
              After installing, {RESTART_SERVER_STEPS}
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
