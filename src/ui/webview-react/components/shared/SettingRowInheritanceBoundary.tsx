import type { ReactNode } from "react";
import { SettingRowInheritanceContext } from "./SettingRowInheritanceContext";

/**
 * Opts everything inside it out of the enclosing `SettingInputRow`'s
 * inheritance state. The row's context describes the row's own single value:
 * its text/number fields show the inherited value as a placeholder and
 * clearing one runs the row's Reset. A composite editor (a list, a table, a
 * layout) holds many inputs that are parts of that value, so a part must
 * never inherit the row's behaviour: clearing one shortcut label would
 * otherwise delete every shortcut. The row's header label, dim state and
 * Reset stay; only the per-field behaviour is removed.
 */
export function SettingRowInheritanceBoundary({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <SettingRowInheritanceContext.Provider value={null}>
      {children}
    </SettingRowInheritanceContext.Provider>
  );
}
