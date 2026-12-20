/**
 * The names and descriptions of the built-in condition checks: the
 * `script: ctrlyoke:<name>` scheme. The checks themselves run in core
 * (`src/core/conditions/`); this module holds only what the dashboard also
 * needs, so it stays free of Node imports.
 */

/** The script prefix that selects a built-in check. */
export const CTRLYOKE_SCRIPT_SCHEME = "ctrlyoke:";

/** Every built-in check's name. Names are permanent once released. */
export const BUILT_IN_CHECKER_NAMES = {
  MADE_COMMITS: "made-commits",
  CLEAN_TREE: "clean-tree",
  NO_GIT_OPERATION: "no-git-operation",
  NO_CONFLICT_MARKERS: "no-conflict-markers",
} as const;

export type BuiltInCheckerName =
  (typeof BUILT_IN_CHECKER_NAMES)[keyof typeof BUILT_IN_CHECKER_NAMES];

/**
 * What each check does, shown wherever a `ctrlyoke:` script is edited. Every
 * check prints nothing on a pass and its reason on a fail, and fails outside a
 * Git repository; the dashboard says that once, not in each entry.
 */
export const BUILT_IN_CHECKER_DESCRIPTIONS: Readonly<
  Record<BuiltInCheckerName, string>
> = {
  [BUILT_IN_CHECKER_NAMES.MADE_COMMITS]:
    "Passes when HEAD has moved since the step started and git status --porcelain shows no uncommitted changes.",
  [BUILT_IN_CHECKER_NAMES.CLEAN_TREE]:
    "Passes when git status --porcelain shows no uncommitted changes.",
  [BUILT_IN_CHECKER_NAMES.NO_GIT_OPERATION]:
    "Passes when no merge, rebase, cherry-pick, revert, or git am is in progress. It looks for MERGE_HEAD, REBASE_HEAD, CHERRY_PICK_HEAD, REVERT_HEAD, rebase-merge, and rebase-apply in the Git directory.",
  [BUILT_IN_CHECKER_NAMES.NO_CONFLICT_MARKERS]:
    "Passes when git diff --check finds no leftover conflict markers in the changes since the step started. Other whitespace errors are ignored.",
};

/** Whether `name` is a built-in check. */
export function isBuiltInCheckerName(
  name: string,
  names: readonly string[] = Object.keys(BUILT_IN_CHECKER_DESCRIPTIONS)
): boolean {
  return names.includes(name);
}

/**
 * The check name in a `ctrlyoke:<name>` script, or `undefined` when the
 * script is not that form. The whole trimmed string must be the reference. A
 * script that starts with the prefix but has more (spaces, a second line)
 * returns `undefined` here, yet `isCheckerScript` still claims it, so it is
 * reported as an invalid reference rather than run as a user script.
 */
export function parseCheckerReference(script: string): string | undefined {
  const trimmed = script.trim();
  if (!trimmed.startsWith(CTRLYOKE_SCRIPT_SCHEME)) return undefined;
  const name = trimmed.slice(CTRLYOKE_SCRIPT_SCHEME.length);
  return /^[a-z][a-z0-9-]*$/.test(name) ? name : undefined;
}

/** Whether a script is `ctrlyoke:` followed by anything, valid name or not. */
export function isCheckerScript(script: string): boolean {
  return script.trim().startsWith(CTRLYOKE_SCRIPT_SCHEME);
}

/**
 * Why a `ctrlyoke:` script cannot run, or `undefined` when it can (or is not
 * a `ctrlyoke:` script at all). Shared by the load-time warning, the run-time
 * error and the dashboard so all three say the same thing. `names` lets tests
 * check against their own set of checks.
 */
export function describeCheckerProblem(
  script: string,
  names: readonly string[] = Object.keys(BUILT_IN_CHECKER_DESCRIPTIONS)
): string | undefined {
  if (!isCheckerScript(script)) return undefined;
  const name = parseCheckerReference(script);
  if (name === undefined) {
    return `'${script.trim()}' is not a valid built-in check reference; use ${CTRLYOKE_SCRIPT_SCHEME}<name>.`;
  }
  if (isBuiltInCheckerName(name, names)) return undefined;
  return `unknown built-in check '${CTRLYOKE_SCRIPT_SCHEME}${name}'.${
    names.length > 0
      ? ` Available checks: ${names.map((n) => CTRLYOKE_SCRIPT_SCHEME + n).join(", ")}.`
      : ""
  }`;
}

/** The description of the built-in check a script names, if it names one. */
export function builtInCheckerDescription(script: string): string | undefined {
  const name = parseCheckerReference(script);
  if (name === undefined || !isBuiltInCheckerName(name)) return undefined;
  return BUILT_IN_CHECKER_DESCRIPTIONS[name as BuiltInCheckerName];
}
