import React from "react";
import { schemaAriaLabel, schemaFieldTitle } from "@utils/schemaPropertyLabels";

export interface SchemaFormFieldProps {
  label: string;
  schemaPath: string;
  description?: string;
  /**
   * Id of the native form control (input, select, textarea, button) this
   * field labels. Omit it for a CodeMirror-based editor: `<label for>` can
   * only target a labelable element, and pointing it at the editor's
   * contenteditable makes Chrome report an incorrect use of `<label for>`.
   * Without it the caption renders as plain text, and the editor's own
   * `aria-label` names it.
   */
  htmlFor?: string;
  children: React.ReactNode;
  setAsDefaultButton?: React.ReactNode;
  className?: string;
  preferDescription?: boolean;
}

/**
 * A labelled form field whose tooltip and accessible name come from the
 * schema property it edits. Shared by the workflow properties panel and the
 * editors it lends to other surfaces (the worktree editor).
 */
export const SchemaFormField: React.FC<SchemaFormFieldProps> = ({
  label,
  schemaPath,
  description,
  htmlFor,
  children,
  setAsDefaultButton,
  className,
  preferDescription = false,
}) => {
  const Caption = htmlFor ? "label" : "span";
  return (
    <div className={`flex flex-col gap-1${className ? ` ${className}` : ""}`}>
      <div className="flex items-center justify-between min-h-[18px]">
        <Caption
          htmlFor={htmlFor}
          title={schemaFieldTitle(
            label,
            schemaPath,
            description,
            preferDescription
          )}
          // aria-label is not allowed on a generic span; the sr-only text
          // below gives the span the same reading.
          aria-label={htmlFor ? schemaAriaLabel(label, schemaPath) : undefined}
          className="text-xs font-semibold uppercase text-description-fg cursor-help"
        >
          {label}
          <span className="sr-only">
            {schemaAriaLabel(label, schemaPath).slice(label.length)}
          </span>
        </Caption>
        {setAsDefaultButton}
      </div>
      {children}
    </div>
  );
};
