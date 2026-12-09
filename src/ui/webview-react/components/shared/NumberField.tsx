import { useEffect, useRef, useState } from "react";
import type {
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { clamp } from "@utils/number";
import { SettingInputRow } from "./SettingInputRow";
import {
  CLEARED_FIELD_KINDS,
  commitClearedField,
  useSettingRowInheritance,
} from "./SettingRowInheritanceContext";

export interface NumberFieldProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  note?: string;
  path?: string;
  sources?: Record<string, SettingSource>;
  onReset?: (path: string) => void;
  activeScope?: SettingWriteScope;
}

export function NumberField({
  id,
  label,
  value,
  min,
  max,
  step,
  onChange,
  note,
  path,
  sources,
  onReset,
  activeScope,
}: NumberFieldProps) {
  return (
    <SettingInputRow
      label={label}
      id={id}
      path={path}
      sources={sources}
      onReset={onReset}
      activeScope={activeScope}
    >
      <NumberFieldInput
        id={id}
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={onChange}
        note={note}
      />
    </SettingInputRow>
  );
}

type InputProps = Pick<
  NumberFieldProps,
  "id" | "value" | "min" | "max" | "step" | "onChange" | "note"
>;

/** Rendered inside the row so it can read the row's inheritance state. */
function NumberFieldInput({
  id,
  value,
  min,
  max,
  step,
  onChange,
  note,
}: InputProps) {
  const inheritance = useSettingRowInheritance();
  const inheriting = inheritance?.inheriting === true;
  const shown = inheriting ? "" : String(value);
  const [localValue, setLocalValue] = useState(shown);
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) {
      setLocalValue(shown);
    }
  }, [shown]);

  const displayNum = Number(localValue);
  const clearing = inheritance !== null && localValue.trim() === "";
  const isInvalid =
    !clearing &&
    Number.isFinite(displayNum) &&
    (displayNum < min || displayNum > max);

  return (
    <>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={localValue}
        placeholder={inheriting ? inheritance?.text : undefined}
        title={inheriting ? inheritance?.text : undefined}
        onChange={(e) => setLocalValue(e.target.value)}
        onFocus={() => {
          focused.current = true;
        }}
        onBlur={(e) => {
          focused.current = false;
          if (
            commitClearedField(
              inheritance,
              e.target.value,
              CLEARED_FIELD_KINDS.NUMBER
            )
          ) {
            setLocalValue("");
            return;
          }
          if (e.target.value.trim() === "") {
            setLocalValue(shown);
            return;
          }
          const next = Number(e.target.value);
          if (Number.isFinite(next)) {
            onChange(clamp(next, min, max));
          }
        }}
        className={`w-full bg-input-bg border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border ${
          isInvalid ? "border-input-error-border" : "border-input-border"
        }`}
      />
      {isInvalid && (
        <p className="text-xs text-error-fg mt-1">
          Enter a value from {min} to {max}.
        </p>
      )}
      {note && <p className="text-xs text-description-fg mt-1">{note}</p>}
    </>
  );
}
