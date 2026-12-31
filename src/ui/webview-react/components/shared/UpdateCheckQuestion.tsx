import { HOSTED_TRANSPORT_STATES } from "@root/types/DashboardConstants";
import { useHostedTransportState } from "@hooks/useHostedTransportState";
import { useOtherDialogOpen } from "@hooks/useOtherDialogOpen";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import {
  selectUpdateQuestionPending,
  useUpdateCheckStore,
} from "@store/updateCheckStore";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { UPDATE_CHECK_CONSENT_TEXT as TEXT } from "./updateCheckConsentText";

const QUESTION_MARKER = "data-update-check-question";

/**
 * Asks whether `ctrlyoke server` may check for updates automatically. It waits
 * for startup and for any other dialog to close.
 */
export function UpdateCheckQuestion() {
  const pending = useUpdateCheckStore(selectUpdateQuestionPending);
  const answer = useUpdateCheckStore((state) => state.answer);
  const close = useUpdateCheckStore((state) => state.closeQuestion);
  const startupSettled = useUiStore(
    (state) =>
      state.startupReady &&
      !state.workspaceFolderRequired &&
      !state.workspaceInitRequired &&
      !state.showLayoutPreference
  );
  // Neither can save an answer: the host is restarting, or the settings file
  // was written by a newer ctrlyoke.
  const cannotSave = useSettingsStore(
    (state) => state.serverRestart !== null || state.globalSettingsReadOnly
  );
  // An answer sent while disconnected is dropped.
  const connected =
    useHostedTransportState() === HOSTED_TRANSPORT_STATES.CONNECTED;
  const ready = pending && startupSettled && !cannotSave && connected;
  const otherDialogOpen = useOtherDialogOpen(ready, QUESTION_MARKER);

  return (
    <Modal
      isOpen={ready && !otherDialogOpen}
      onClose={close}
      title={TEXT.title}
      size="sm"
      wrapTitle
      restoreFocusOnClose
      footer={
        // Equal columns and one variant: neither answer is favored.
        <div className="grid w-full grid-cols-2 gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => answer(true)}
          >
            {TEXT.yes}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => answer(false)}
          >
            {TEXT.no}
          </Button>
        </div>
      }
    >
      <div
        className="space-y-2 text-sm wrap-break-word"
        {...{ [QUESTION_MARKER]: true }}
      >
        <p>{TEXT.body}</p>
        <a
          href={TEXT.privacyPolicyUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-block text-link-fg hover:underline"
        >
          {TEXT.privacyPolicyLabel}
        </a>
      </div>
    </Modal>
  );
}
