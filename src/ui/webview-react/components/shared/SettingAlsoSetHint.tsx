import type { MouseEvent } from "react";
import type { SettingWriteScope } from "@root/types/DashboardConstants";

interface Props {
  scope: SettingWriteScope;
  onSwitch: (scope: SettingWriteScope) => void;
}

/**
 * "also set in user" next to a setting whose other layer sets it too (the
 * equivalent of VS Code's "(Modified in User)"). Clicking switches the
 * drawer's scope tab. It stops the click so it never toggles a checkbox
 * inside a surrounding <label>.
 */
export function SettingAlsoSetHint({ scope, onSwitch }: Props) {
  return (
    <button
      type="button"
      className="text-xxs text-description-fg underline hover:text-foreground"
      title={`This setting is also set in ${scope} settings. Switch to ${scope}.`}
      onClick={(e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        onSwitch(scope);
      }}
    >
      also set in {scope}
    </button>
  );
}
