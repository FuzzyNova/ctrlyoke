import { SHOW_KEYBOARD_SHORTCUTS_SHORTCUT } from "@hooks/useKeyboardShortcutsKeyHandler";
import {
  READ_LAST_RESPONSE_SHORTCUT,
  READ_STEP_RESPONSE_SHORTCUT,
} from "@hooks/useReadLastResponseKeyHandler";
import { isStandalone } from "@hooks/useVsCodeApi";
import { useKeyboardShortcutsStore } from "@store/keyboardShortcutsStore";
import { getKeyboardShortcutGroups } from "@utils/keyboardShortcuts";
import { formatAltShortcut } from "@utils/platform";
import { Modal } from "./Modal";

/**
 * Every dashboard shortcut in plain tables, one per group, so a screen reader
 * can move between them by heading and read each row as "shortcut, action".
 */
export function KeyboardShortcutsModal() {
  const isOpen = useKeyboardShortcutsStore((state) => state.isOpen);
  const close = useKeyboardShortcutsStore((state) => state.close);
  if (!isOpen) return null;

  const groups = getKeyboardShortcutGroups({
    readLastResponse: formatAltShortcut(READ_LAST_RESPONSE_SHORTCUT),
    readStepResponse: formatAltShortcut(READ_STEP_RESPONSE_SHORTCUT),
    showShortcuts: formatAltShortcut(SHOW_KEYBOARD_SHORTCUTS_SHORTCUT),
    isBrowserDashboard: isStandalone,
  });

  return (
    <Modal
      isOpen
      onClose={close}
      title="Keyboard shortcuts"
      size="md"
      restoreFocusOnClose
    >
      <div className="space-y-5">
        {groups.map((group) => (
          <section key={group.title}>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-description-fg">
              {group.title}
            </h3>
            <table className="w-full text-sm">
              <thead className="sr-only">
                <tr>
                  <th scope="col">Shortcut</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {group.entries.map((entry) => (
                  <tr
                    key={entry.keys + entry.action}
                    className="border-b border-panel-border last:border-0"
                  >
                    <th
                      scope="row"
                      className="w-40 whitespace-nowrap py-1.5 pr-3 text-left font-normal"
                    >
                      <kbd className="rounded-sm border border-panel-border px-1.5 py-0.5 font-mono text-xs">
                        {entry.keys}
                      </kbd>
                    </th>
                    <td className="py-1.5 text-foreground">{entry.action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
        <p className="text-xs text-description-fg">
          On macOS, Option is the Alt key. These work while the dashboard has
          focus, except in the terminal, which keeps its own Alt keys.
        </p>
      </div>
    </Modal>
  );
}
