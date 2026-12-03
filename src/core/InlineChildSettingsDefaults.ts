import type { ExecutionPropertyDefaults } from "../types/ExecutionPropertyResolver";
import { PromptFileLoader } from "./orchestration/PromptFileLoader";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";

/**
 * The settings layer of an inline child's steps (layer 4 of the plan's
 * Inheritance section), as a launch applies it. A launched child seeds its own
 * working-file root from `PromptFileLoader.populateSettingsDefaults`, which
 * fills keys that `SettingsPropertyResolver.createDefaults` leaves unset
 * (`toolPermissions`, `endCondition`, `preCondition`, `errorBehavior`,
 * `hooks`). Resolving an inline child's preview against those bare defaults
 * understated what the child runs with, a permission mode above all.
 *
 * These stay *defaults*: any authored value at a higher layer (inline step,
 * inline root, the parent's authored root) still wins, and the child still
 * does not inherit the parent's settings-backfilled keys
 * (`authoredWorkingRoot`). Top-level (non-inline) previews do not use this.
 */
export function withInlineChildSettingsDefaults(
  defaults: ExecutionPropertyDefaults
): ExecutionPropertyDefaults {
  const seeded = PromptFileLoader.populateSettingsDefaults({});
  return {
    ...defaults,
    hooks: seeded.hooks as ExecutionPropertyDefaults["hooks"],
    // A reference default is seeded with its preset into the child's own map,
    // so the child runs the resolved condition; previews use that directly.
    endCondition: ConfigurationUtils.getDefaultEndCondition() ?? null,
    preCondition: ConfigurationUtils.getDefaultPreCondition() ?? null,
    errorBehavior:
      seeded.errorBehavior as ExecutionPropertyDefaults["errorBehavior"],
    toolPermissions:
      seeded.toolPermissions as ExecutionPropertyDefaults["toolPermissions"],
  };
}
