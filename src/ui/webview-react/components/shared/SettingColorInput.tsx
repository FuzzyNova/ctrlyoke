import { useEffect, useRef, useState } from "react";
import { InheritedDim } from "./InheritedDim";

interface Props {
  id: string;
  value: string;
  onCommit: (value: string) => void;
  /** Called on every change while the picker is open (live previews). */
  onPreview?: (value: string) => void;
  title?: string;
  disabled?: boolean;
  className?: string;
}

function normalizeColor(value: string): string {
  const shortHex = /^#([\da-f])([\da-f])([\da-f])$/i.exec(value);
  if (shortHex) {
    return `#${shortHex[1]}${shortHex[1]}${shortHex[2]}${shortHex[2]}${shortHex[3]}${shortHex[3]}`.toLowerCase();
  }
  return value.toLowerCase();
}

/**
 * A color picker row control. The picker previews locally and writes on blur,
 * and only when the color changed: inside the drawer an inheriting layer must
 * not gain an explicit value just because the picker was focused. While the
 * layer inherits, the inherited color shows dimmed.
 */
export function SettingColorInput({
  id,
  value,
  onCommit,
  onPreview,
  title,
  disabled,
  className,
}: Props) {
  const [local, setLocal] = useState(value);
  const dirty = useRef(false);
  useEffect(() => {
    setLocal(value);
    dirty.current = false;
  }, [value]);
  return (
    <InheritedDim>
      <input
        id={id}
        type="color"
        value={local}
        onChange={(e) => {
          dirty.current = true;
          setLocal(e.target.value);
          onPreview?.(e.target.value);
        }}
        onBlur={(e) => {
          if (
            dirty.current &&
            normalizeColor(e.target.value) !== normalizeColor(value)
          ) {
            onCommit(e.target.value);
          }
          dirty.current = false;
        }}
        disabled={disabled}
        title={title}
        className={`w-full h-8 cursor-pointer rounded-sm border border-input-border p-0.5 bg-input-bg${disabled ? " disabled:cursor-not-allowed disabled:opacity-50" : ""}${className ? ` ${className}` : ""}`}
      />
    </InheritedDim>
  );
}
