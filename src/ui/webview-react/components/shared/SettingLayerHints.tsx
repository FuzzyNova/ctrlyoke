import type { useSettingLayerState } from "@components/settings/SettingsLayerContext";
import { describeInheritance } from "@components/settings/settingsLayerView";
import { SettingAlsoSetHint } from "./SettingAlsoSetHint";

type LayerState = ReturnType<typeof useSettingLayerState>;

/**
 * What a settings header says about the active scope layer: the one source an
 * inheriting layer's value comes from ("inherited from user" / "default") and
 * the "also set in X" hint. Renders nothing outside the settings drawer.
 */
export function SettingLayerHints({ layer }: { layer: LayerState }) {
  if (!layer) return null;
  const inherited =
    layer.hasOwnValue || layer.withheldState
      ? null
      : describeInheritance(layer);
  return (
    <>
      {inherited && (
        <span
          className="text-xxs italic text-description-fg"
          title={inherited.text}
        >
          {inherited.label}
        </span>
      )}
      {layer.withheldState && (
        <span className="text-xxs italic text-description-fg" role="status">
          Workspace value{" "}
          {layer.withheldState === "pending" ? "pending approval" : "denied"}
        </span>
      )}
      {layer.alsoSetIn && (
        <SettingAlsoSetHint
          scope={layer.alsoSetIn}
          onSwitch={layer.setActiveScope}
        />
      )}
    </>
  );
}
