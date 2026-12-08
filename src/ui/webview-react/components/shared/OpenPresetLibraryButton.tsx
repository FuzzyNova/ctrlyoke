import { useUiStore } from "../../store/uiStore";
import type { SettingsCatalogEntry } from "../settings/settingsCatalog";
import { Button } from "./Button";
import { Icon } from "./Icon";

interface OpenPresetLibraryButtonProps {
  /** Which catalog the button opens, for the tooltip ("condition"). */
  catalog: string;
  /** The library card's landmark in `SETTINGS_CATALOG`; Settings scrolls to it. */
  landmark: SettingsCatalogEntry;
  /** Icon only, for a narrow panel. */
  narrow: boolean;
}

/**
 * The "Open library" button on a preset section header: it opens Settings →
 * Workflow → Definitions scrolled to that catalog's library card.
 */
export function OpenPresetLibraryButton({
  catalog,
  landmark,
  narrow,
}: OpenPresetLibraryButtonProps) {
  return (
    <Button
      size="sm"
      variant="secondary"
      className="shrink-0 gap-1"
      title={
        narrow
          ? "Open library"
          : `Open the ${catalog} preset library in Settings`
      }
      aria-label="Open library"
      onClick={() => useUiStore.getState().revealGlobalSetting(landmark)}
    >
      <Icon name="library" className="text-xxs" />
      {!narrow && "Open library"}
    </Button>
  );
}
