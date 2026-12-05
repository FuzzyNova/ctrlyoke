import { useEffect } from "react";
import { useUiStore } from "@store/uiStore";
import { shouldExitFocusModeOnKey } from "@utils/focusMode";

/** Leaves focus mode on an Escape pressed outside the step editor. */
export function useFocusModeEscape(): void {
  const focusModeOpen = useUiStore((s) => s.focusModeOpen);
  const setFocusModeOpen = useUiStore((s) => s.setFocusModeOpen);

  useEffect(() => {
    if (!focusModeOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!shouldExitFocusModeOnKey(event)) return;
      event.preventDefault();
      setFocusModeOpen(false);
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [focusModeOpen, setFocusModeOpen]);
}
