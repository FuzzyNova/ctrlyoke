import { useRef } from "react";
import { announceStepResponse } from "@hooks/useOutputAnnouncer";
import { useReadStepResponseStore } from "@store/readStepResponseStore";
import { Modal } from "./Modal";

/**
 * Picks one step to have read aloud through the screen-reader live region.
 * Opened by Alt+Shift+L; each step is a button, so Tab and the arrow keys of
 * a screen reader move between them and Enter reads the one in focus.
 */
export function ReadStepResponseModal() {
  const options = useReadStepResponseStore((state) => state.options);
  const close = useReadStepResponseStore((state) => state.close);
  const firstButtonRef = useRef<HTMLButtonElement>(null);

  if (!options) return null;

  return (
    <Modal
      isOpen
      onClose={close}
      title="Read step response"
      size="sm"
      initialFocusRef={firstButtonRef}
      restoreFocusOnClose
    >
      <ul className="space-y-1" aria-label="Steps with a response">
        {options.map((option, index) => (
          <li key={`${option.target.kind}:${option.target.index}`}>
            <button
              ref={index === 0 ? firstButtonRef : undefined}
              type="button"
              className="w-full rounded-sm border border-panel-border px-3 py-2 text-left text-sm text-foreground hover:bg-list-hover focus:outline-hidden focus-visible:ring-1 focus-visible:ring-focus-border"
              onClick={() => {
                close();
                announceStepResponse(option.target);
              }}
            >
              {option.label}
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
