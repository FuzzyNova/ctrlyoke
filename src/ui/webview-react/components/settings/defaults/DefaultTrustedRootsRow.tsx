import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import {
  DEFAULT_TRUSTED_ROOTS_MODES,
  MESSAGE_TYPES,
  SETTING_PATHS,
  SETTING_SCOPES,
  type DefaultTrustedRootsMode,
} from "@root/types/DashboardConstants";
import {
  DEFAULT_TRUSTED_ROOTS_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";
import {
  isDefaultTrustedExternalRoots,
  readDefaultTrustedExternalRoots,
} from "@root/utils/DefaultTrustedExternalRoots";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { defaultAgentExternalRoots } from "@utils/trustedExternalRoots";
import { SETTINGS_CATALOG } from "../settingsCatalog";
import { CustomSelect } from "../../shared/CustomSelect";
import { InheritedDim } from "../../shared/InheritedDim";
import { SettingInputRow } from "../../shared/SettingInputRow";
import { SettingRowInheritanceBoundary } from "../../shared/SettingRowInheritanceBoundary";
import { TrustedRootsListEditor } from "../../shared/TrustedRootsListEditor";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

const PATH = SETTING_PATHS.DEFAULTS_TRUSTED_EXTERNAL_ROOTS;

/** `defaults.trustedExternalRoots`: the folders agents get by default. */
export function DefaultTrustedRootsRow({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const vscode = useVsCodeApi();
  const sources = settings.sources as Record<string, SettingSource>;
  const configured: unknown = settings.settings.defaults.trustedExternalRoots;
  // A malformed value gives agents no folders, so it shows as None.
  const value = readDefaultTrustedExternalRoots(configured);
  const malformed =
    configured !== undefined && !isDefaultTrustedExternalRoots(configured);
  const mode: DefaultTrustedRootsMode = Array.isArray(value)
    ? DEFAULT_TRUSTED_ROOTS_MODES.CUSTOM
    : value === null
      ? DEFAULT_TRUSTED_ROOTS_MODES.NONE
      : DEFAULT_TRUSTED_ROOTS_MODES.ALL;

  // What this scope's tab gets now. The user tab leaves out workspace folders,
  // so a list made there never carries them into other workspaces.
  const trusted = settings.externalFileRootsByScope ?? {
    user: settings.settings.permissions.trustedExternalRoots,
    workspace: [],
  };
  const roots = defaultAgentExternalRoots(
    value,
    activeScope === SETTING_SCOPES.WORKSPACE
      ? trusted
      : { user: trusted.user, workspace: [] }
  );

  const handleModeChange = (next: string) => {
    // Choosing the option already shown repairs a malformed value.
    if (next === mode && !malformed) return;
    if (next === DEFAULT_TRUSTED_ROOTS_MODES.ALL) {
      onUpdate(PATH, DEFAULT_TRUSTED_ROOTS_MODES.ALL);
    } else if (next === DEFAULT_TRUSTED_ROOTS_MODES.NONE) {
      onUpdate(PATH, null);
    } else {
      onUpdate(PATH, roots);
    }
  };

  return (
    <SettingInputRow
      settingKey="defaults.trustedExternalRoots"
      id="default-trusted-external-roots"
      sources={sources}
      onReset={onReset}
      activeScope={activeScope}
    >
      <CustomSelect
        id="default-trusted-external-roots"
        value={mode}
        onChange={handleModeChange}
        schemaPath={PATH}
        options={toSelectOptions(DEFAULT_TRUSTED_ROOTS_OPTIONS_META, PATH)}
      />
      {mode === DEFAULT_TRUSTED_ROOTS_MODES.CUSTOM && (
        <InheritedDim className="mt-2">
          <SettingRowInheritanceBoundary>
            <div role="group" aria-label={SETTINGS_CATALOG[PATH].label}>
              <TrustedRootsListEditor
                entries={roots.map((path) => ({ path }))}
                showDecisionStatus={false}
                onAdd={(path) => onUpdate(PATH, [...roots, path])}
                onBrowse={() =>
                  vscode.postMessage({
                    type: MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT,
                    scope: activeScope,
                    target: PATH,
                  })
                }
                onRemove={(path) =>
                  onUpdate(
                    PATH,
                    roots.filter((root) => root !== path)
                  )
                }
              />
            </div>
          </SettingRowInheritanceBoundary>
        </InheritedDim>
      )}
    </SettingInputRow>
  );
}
