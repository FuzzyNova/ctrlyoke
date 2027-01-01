import React, { createContext, useContext } from "react";

const ReadOnlyFieldsContext = createContext(false);

/**
 * Whether a control is disabled, either by its own prop or by an enclosing
 * `ReadOnlyFields`. Native controls are disabled by the fieldset; a control
 * that is not one (a CodeMirror field), or that can open without its trigger
 * being clicked (a shortcut-addressable picker), calls this.
 */
export function useFieldDisabled(disabled = false): boolean {
  return useContext(ReadOnlyFieldsContext) || disabled;
}

/**
 * Disables every control inside while leaving the text selectable, which
 * `inert` and `pointer-events-none` do not.
 */
export const ReadOnlyFields: React.FC<{
  readOnly: boolean;
  children: React.ReactNode;
}> = ({ readOnly, children }) => (
  <ReadOnlyFieldsContext.Provider value={readOnly}>
    <fieldset disabled={readOnly} className="contents">
      {children}
    </fieldset>
  </ReadOnlyFieldsContext.Provider>
);
