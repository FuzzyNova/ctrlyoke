import type { ReactNode } from "react";
import { useSettingLayerState } from "@components/settings/SettingsLayerContext";
import { describeInheritance } from "@components/settings/settingsLayerView";
import { useSettingRowInheritance } from "./SettingRowInheritanceContext";

interface Props {
  /**
   * The setting's path, for an aggregate (object/list) control that is not
   * inside a `SettingInputRow`. Without it the enclosing row's state is used.
   */
  path?: string;
  className?: string;
  children: ReactNode;
}

/**
 * Dims a control that has no placeholder to show, such as a color picker, a
 * list editor or a segmented toggle, while the active scope layer inherits its
 * value. The control keeps showing the inherited value; the first change
 * writes an explicit value to the active layer. Outside the settings drawer it
 * is a plain wrapper.
 */
export function InheritedDim({ path, className, children }: Props) {
  const row = useSettingRowInheritance();
  const layer = useSettingLayerState(path);
  const inheritance = path
    ? layer && !layer.hasOwnValue
      ? describeInheritance(layer)
      : null
    : row?.inheriting
      ? row
      : null;
  const classes = [className, inheritance ? "opacity-60" : undefined]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={classes || undefined}
      title={inheritance ? inheritance.text : undefined}
    >
      {children}
    </div>
  );
}
