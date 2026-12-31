import { useLayoutEffect, useState } from "react";

/**
 * Whether a modal dialog is on screen, other than the one that contains an
 * element with the `ownMarker` attribute. Watches the page only while
 * `active`, and reports `true` until it has looked.
 */
export function useOtherDialogOpen(
  active: boolean,
  ownMarker: string
): boolean {
  const [open, setOpen] = useState(true);
  useLayoutEffect(() => {
    if (!active) {
      setOpen(true);
      return;
    }
    const look = () =>
      setOpen(
        Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
          (dialog) => !dialog.querySelector(`[${ownMarker}]`)
        )
      );
    look();
    const observer = new MutationObserver(look);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [active, ownMarker]);
  return open;
}
