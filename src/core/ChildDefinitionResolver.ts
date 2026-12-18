import type { PromptFile, SubWorkflowStep } from "../types/CtrlYokeTypes";
import type { SettingsDefaultsSource } from "../types/RunSettingsSnapshot";
import {
  SUB_WORKFLOW_SOURCE_KINDS,
  type ChildDefinitionInputs,
} from "../types/SubWorkflowTypes";
import { inheritedParentRootOf } from "../utils/InlineSubWorkflowMaterializer";
import {
  buildChildDefinitionBase,
  type BuiltChildDefinition,
  type ChildDefinitionBaseInputs,
} from "./ChildDefinitionBuilder";
import {
  mergeSettingsDefaults,
  populateSettingsDefaults,
  workflowPropertiesOf,
} from "./SettingsDefaults";

/**
 * The child definition resolver (editable running sub-workflow settings plan
 * §4.2). A started child's effective definition is a pure function of the
 * root run file: each level is built from its wrapper's current body, layered
 * over the level above as it is now, with settings defaults computed from one
 * settings source (the root run's snapshot for a started tree, the live
 * settings for a preview) against that level's current explicit values. No
 * launch record feeds it, and nothing here reads or writes a file.
 */

/** The host's variable overrides a load applied (the CLI's `--var`). */
export function hostVarsOf(promptFile: PromptFile): Record<string, string> {
  const names =
    (promptFile as PromptFile & { _runtime?: { cliVarNames?: string[] } })
      ._runtime?.cliVarNames ?? [];
  const vars = promptFile.vars ?? {};
  const hostVars: Record<string, string> = {};
  for (const name of names) {
    if (vars[name] !== undefined) hostVars[name] = vars[name];
  }
  return hostVars;
}

/** One resolved level. */
export interface ResolvedChildLevel {
  /** The level's definition, settings defaults and `_runtime` keys applied. */
  readonly definition: BuiltChildDefinition;
  /** The defaults the settings source filled in (what a launch records). */
  readonly settingsDefaults: Record<string, unknown>;
}

/**
 * Resolve one level from its wrapper: {@link buildChildDefinitionBase} (an
 * inline level layered over `inputs.inherited`, a file level from its
 * snapshot body, host vars applied), then the settings defaults computed
 * against the level's own explicit values. An explicit value always wins: a
 * default only fills what nothing set (`mergeSettingsDefaults`). A file level
 * seeds its condition, worktree and step preset catalogs; an inline level
 * inherits its parent's. Throws what the base build throws.
 */
export function resolveChildLevel(
  wrapper: SubWorkflowStep,
  inputs: ChildDefinitionBaseInputs,
  settings: SettingsDefaultsSource,
  options: { testIsolation?: boolean } = {}
): ResolvedChildLevel {
  const base = buildChildDefinitionBase(wrapper, inputs, options);
  return applyLevelSettingsDefaults(
    base,
    inputs.source === SUB_WORKFLOW_SOURCE_KINDS.FILE,
    settings,
    Object.keys(inputs.hostVars)
  );
}

/**
 * Fill one level's settings defaults into its authored definition: the single
 * step every preview and the execution resolver share. An explicit value
 * wins; a file level (`seedCatalogs`) also seeds the condition, worktree and
 * step preset catalogs, an inline level inherits its parent's.
 */
export function applyLevelSettingsDefaults(
  base: PromptFile,
  seedCatalogs: boolean,
  settings: SettingsDefaultsSource,
  cliVarNames: readonly string[] = []
): ResolvedChildLevel {
  const explicit = workflowPropertiesOf(base);
  const settingsDefaults = populateSettingsDefaults(
    explicit,
    seedCatalogs,
    settings
  );
  const merged = mergeSettingsDefaults(explicit, settingsDefaults);
  return {
    definition: {
      ...base,
      ...merged.values,
      _runtime: {
        settingsDefaultedKeys: merged.defaultedKeys,
        cliVarNames: [...cliVarNames],
      },
    },
    settingsDefaults,
  };
}

/** What the chain needs to know of one level besides its container. */
export interface ChildChainLevelSource {
  readonly wrapper: SubWorkflowStep;
  readonly source?: ChildDefinitionInputs["source"];
  /** The level's display name (attempt identity, from its launch record). */
  readonly displayName: string;
  readonly testIsolation?: boolean;
}

/**
 * Resolve every level of a child's chain from the root run file, outermost
 * first. `locate(container, index)` finds level `index`'s wrapper in its
 * container (the root for level 0, the level above's resolved definition
 * after it) and returns `undefined` when it is gone, which makes the whole
 * chain `undefined`. Each inline level inherits the level above's AUTHORED
 * root (Q11: its settings-defaulted keys are stripped, `inheritedParentRootOf`),
 * and host vars are the root's (`_runtime.cliVarNames` over its `vars`).
 * Throws when a level does not build.
 */
export function resolveChildChain<Level extends ChildChainLevelSource>(
  rootFile: PromptFile,
  depth: number,
  locate: (container: PromptFile, index: number) => Level | undefined,
  settings: SettingsDefaultsSource
): { level: Level; resolved: ResolvedChildLevel }[] | undefined {
  const hostVars = hostVarsOf(rootFile);
  const levels: { level: Level; resolved: ResolvedChildLevel }[] = [];
  let container: PromptFile = rootFile;
  for (let index = 0; index < depth; index++) {
    const level = locate(container, index);
    if (!level) return undefined;
    const file = level.source === SUB_WORKFLOW_SOURCE_KINDS.FILE;
    const resolved = resolveChildLevel(
      level.wrapper,
      {
        ...(file
          ? { source: SUB_WORKFLOW_SOURCE_KINDS.FILE }
          : { inherited: inheritedParentRootOf(container) }),
        hostVars,
        displayName: level.displayName,
      },
      settings,
      { testIsolation: level.testIsolation === true }
    );
    levels.push({ level, resolved });
    container = resolved.definition;
  }
  return levels;
}
