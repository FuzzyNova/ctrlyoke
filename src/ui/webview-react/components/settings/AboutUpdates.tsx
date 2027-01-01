import { SETTING_PATHS } from "@root/types/DashboardConstants";
import { UPDATE_AUTOMATIC_SETTINGS } from "@root/types/UpdateCheckTypes";
import { useSettingsStore } from "@store/settingsStore";
import { useUpdateCheckStore } from "@store/updateCheckStore";
import { formatTimestamp } from "@utils/time";
import { describeUpdateStatus } from "@utils/updateCheckText";
import { getUpdateIndicator } from "@utils/updateDialogText";
import { Button } from "../shared/Button";
import { COLUMN_HEADING_CLASS } from "../shared/headingStyles";
import { SettingToggleRow } from "../shared/SettingToggleRow";
import { SettingsLayerContext } from "./SettingsLayerContext";

/** Update status and controls; renders nothing outside `ctrlyoke server`. */
export function AboutUpdates() {
  const status = useUpdateCheckStore((state) => state.status);
  const checkError = useUpdateCheckStore((state) => state.checkError);
  const answerError = useUpdateCheckStore((state) => state.answerError);
  const checkNow = useUpdateCheckStore((state) => state.checkNow);
  const requestQuestion = useUpdateCheckStore((state) => state.requestQuestion);
  const answer = useUpdateCheckStore((state) => state.answer);
  const serverState = useUpdateCheckStore((state) => state.serverUpdateState);
  const starting = useUpdateCheckStore((state) => state.serverUpdateStarting);
  const openDialog = useUpdateCheckStore((state) => state.openDialog);
  const readOnly = useSettingsStore((state) => state.globalSettingsReadOnly);

  if (!status) return null;
  const update = getUpdateIndicator(status.evaluation, serverState, starting);

  return (
    <section
      className="space-y-2"
      data-settings-search-id="landmark:about:updates"
    >
      <h3 className={COLUMN_HEADING_CLASS}>Updates</h3>
      <p
        role="status"
        className="wrap-break-word text-foreground"
        data-settings-search-ignore
      >
        {describeUpdateStatus(status.evaluation, serverState, starting)}
      </p>
      {status.lastCheckedAt !== undefined && (
        <p className="text-xs text-description-fg" data-settings-search-ignore>
          Last checked: {formatTimestamp(status.lastCheckedAt)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {update && (
          <Button type="button" size="sm" onClick={openDialog}>
            {update.busy || update.failed ? "View details" : "View update"}
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={status.checking}
          onClick={checkNow}
        >
          {status.checking ? "Checking…" : "Check for updates"}
        </Button>
      </div>
      {checkError && (
        <p
          role="alert"
          className="wrap-break-word text-xs text-error-fg"
          data-settings-search-ignore
        >
          Couldn’t check for updates. {checkError}
        </p>
      )}
      {/* A user setting: the scope tabs don't apply to it. */}
      <SettingsLayerContext.Provider value={null}>
        <SettingToggleRow
          settingKey={SETTING_PATHS.UPDATES_CHECK_AUTOMATICALLY}
          checked={status.automaticSetting === UPDATE_AUTOMATIC_SETTINGS.ON}
          disabled={readOnly}
          onChange={(checked) => (checked ? requestQuestion() : answer(false))}
        />
      </SettingsLayerContext.Provider>
      {answerError && (
        <p
          role="alert"
          className="wrap-break-word text-xs text-error-fg"
          data-settings-search-ignore
        >
          Couldn’t save your choice. {answerError}
        </p>
      )}
    </section>
  );
}
