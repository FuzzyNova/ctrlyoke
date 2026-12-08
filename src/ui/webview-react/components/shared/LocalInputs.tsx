import { useLocalInput } from "@hooks/useLocalInput";
import {
  CLEARED_FIELD_KINDS,
  commitClearedField,
  useSettingRowInheritance,
} from "./SettingRowInheritanceContext";
import type React from "react";
import {
  parseNumberOrVariable,
  type WorkflowVariablePlaceholder,
} from "@utils/wholeValueVariables";

type LocalTextInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "onChange"
> & {
  value: string;
  onCommit: (value: string) => void;
  onValueChange?: (value: string) => void;
};

export function LocalTextInput({
  value,
  onCommit,
  onValueChange,
  ...props
}: LocalTextInputProps) {
  const inheritance = useSettingRowInheritance();
  const inheriting = inheritance?.inheriting === true;
  const local = useLocalInput(
    inheriting ? "" : value,
    (raw) => {
      if (!commitClearedField(inheritance, raw)) onCommit(raw);
    },
    onValueChange
  );
  const inheritedProps =
    inheriting && inheritance
      ? { placeholder: inheritance.text, title: inheritance.text }
      : {};
  return <input type="text" {...props} {...inheritedProps} {...local} />;
}

type LocalNumberInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "onChange" | "type" | "value"
> & {
  value: number | undefined;
  onCommit: (value: number | undefined) => void;
  parse?: (raw: string) => number | undefined;
  allowEmpty?: boolean;
};

export function LocalNumberInput({
  value,
  onCommit,
  parse,
  allowEmpty = false,
  ...props
}: LocalNumberInputProps) {
  const inheritance = useSettingRowInheritance();
  const inheriting = inheritance?.inheriting === true;
  const normalize = (raw: string) => {
    if (parse) return parse(raw);
    if (allowEmpty && raw.trim() === "") return undefined;
    return Number(raw);
  };
  // An optional field's own `undefined` already means "no value"; the drawer
  // only takes over its empty commit while it is inheriting.
  const clearsKey = (raw: string) =>
    raw.trim() === "" &&
    inheritance !== null &&
    (!allowEmpty || inheriting) &&
    (inheriting || inheritance.clear !== undefined);
  const local = useLocalInput(
    inheriting ? "" : allowEmpty ? String(value ?? "") : String(value),
    (raw) => {
      if (clearsKey(raw))
        commitClearedField(inheritance, raw, CLEARED_FIELD_KINDS.NUMBER);
      else onCommit(normalize(raw));
    },
    undefined,
    (raw) =>
      clearsKey(raw)
        ? ""
        : String(normalize(raw) ?? (allowEmpty ? "" : undefined))
  );
  const inheritedProps =
    inheriting && inheritance
      ? { placeholder: inheritance.text, title: inheritance.text }
      : {};
  return <input type="number" {...props} {...inheritedProps} {...local} />;
}

/** A number field that may also hold a typed whole-value `{{name}}`. */
export type NumberOrVariable = number | WorkflowVariablePlaceholder;

type LocalNumberOrVariableInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "onChange" | "type" | "value"
> & {
  value: NumberOrVariable | undefined;
  onCommit: (value: NumberOrVariable | undefined) => void;
  /** Parses numeric text; a typed `{{name}}` bypasses it and is kept as is. */
  parse: (raw: string) => number | undefined;
};

/**
 * Number input for a `kind: value` field: it accepts digits or a typed
 * `{{name}}`, so it renders as text with a numeric keyboard hint.
 */
export function LocalNumberOrVariableInput({
  value,
  onCommit,
  parse,
  ...props
}: LocalNumberOrVariableInputProps) {
  const normalize = (raw: string) => parseNumberOrVariable(raw, parse);
  const local = useLocalInput(
    String(value ?? ""),
    (raw) => onCommit(normalize(raw)),
    undefined,
    (raw) => String(normalize(raw) ?? "")
  );
  return <input type="text" inputMode="decimal" {...props} {...local} />;
}

type LocalTextareaProps = Omit<
  React.TextareaHTMLAttributes<HTMLTextAreaElement>,
  "onChange"
> & {
  value: string;
  onCommit: (value: string) => void;
};

export function LocalTextarea({
  value,
  onCommit,
  ...props
}: LocalTextareaProps) {
  const inheritance = useSettingRowInheritance();
  const inheriting = inheritance?.inheriting === true;
  const local = useLocalInput(inheriting ? "" : value, (raw) => {
    if (!commitClearedField(inheritance, raw)) onCommit(raw);
  });
  // A placeholder the caller supplies (a default prompt, say) already says what
  // an unset field does, so it stays unless the value comes from the user layer.
  const showInheritedText =
    inheriting &&
    inheritance &&
    (inheritance.inheritedFrom === "user" || !props.placeholder);
  const inheritedProps =
    inheriting && inheritance
      ? {
          ...(showInheritedText ? { placeholder: inheritance.text } : {}),
          title: inheritance.text,
        }
      : {};
  return <textarea {...props} {...inheritedProps} {...local} />;
}
