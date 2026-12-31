import { useEffect } from "react";
import { UPDATE_CHANGELOG_URL } from "@root/types/DashboardConstants";
import { UPDATE_CHECK_STATUSES } from "@root/types/UpdateCheckTypes";
import { useUpdateCheckStore } from "@store/updateCheckStore";
import { getUpdateVersion, isActionableUpdate } from "@utils/updateDialogText";
import { RESTART_SERVER_STEPS } from "@utils/updateCheckText";
import { Button } from "./Button";
import { CopyButton } from "./CopyButton";
import { Modal } from "./Modal";

interface UpdateDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

/** Instructions for the current update status. This dialog never updates. */
export function UpdateDialog({ isOpen, onClose }: UpdateDialogProps) {
  const status = useUpdateCheckStore((state) => state.status);
  const evaluation = status?.evaluation;
  const open = isOpen && isActionableUpdate(evaluation);
  useEffect(() => {
    if (isOpen && !isActionableUpdate(evaluation)) onClose();
  }, [evaluation, isOpen, onClose]);
  if (!evaluation || !open) return null;

  const currentVersion = status.runningVersion;
  const updateVersion = getUpdateVersion(evaluation);
  if (!updateVersion) return null;
  const command = `npm install -g ctrlyoke@${updateVersion}`;
  const installedButNotRunning =
    evaluation.status === UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING;

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title={
        installedButNotRunning
          ? "Restart to finish updating"
          : "Update ctrlyoke"
      }
      size="sm"
      restoreFocusOnClose
      bodyClassName="space-y-3 px-4 py-3 text-sm sm:px-6 sm:py-4"
      footer={
        <div className="flex justify-end">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <p className="wrap-break-word">
        Current version: <strong>{currentVersion}</strong>
      </p>
      <p className="wrap-break-word">
        {installedButNotRunning ? "Installed version" : "New version"}:{" "}
        <strong>{updateVersion}</strong>
      </p>
      {evaluation.status === UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED && (
        <p className="wrap-break-word">
          This version requires Node.js {evaluation.requiredNodeRange}. Update
          Node.js first.
        </p>
      )}
      {evaluation.status === UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE && (
        <>
          <a
            href={UPDATE_CHANGELOG_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-block text-link-fg hover:underline"
          >
            What&apos;s new
          </a>
          <div className="flex min-w-0 items-start gap-2 rounded-sm border border-panel-border bg-input-bg p-2">
            <code className="min-w-0 flex-1 whitespace-pre-wrap wrap-break-word">
              {command}
            </code>
            <CopyButton
              text={command}
              label="Copy install command"
              className="icon-btn cy-touch-hit shrink-0 p-1"
            />
          </div>
          <p className="wrap-break-word">
            After installing, {RESTART_SERVER_STEPS}
          </p>
        </>
      )}
      {installedButNotRunning && (
        <p className="wrap-break-word">
          To finish updating, {RESTART_SERVER_STEPS}
        </p>
      )}
    </Modal>
  );
}
