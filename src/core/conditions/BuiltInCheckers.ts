/**
 * Built-in condition checkers: the `script: ctrlyoke:<name>` scheme.
 *
 * A checker is a check ctrlyoke runs itself, in-process, with no shell and no
 * child process, so it behaves the same on every platform and under every
 * host (extension, CLI, hosted server). It returns what a script would
 * produce, so comparison operators and `$endCondition:*` substitution treat
 * it exactly like a shell script. This module must stay free of `vscode`
 * imports: the CLI and hosted server load the evaluator too.
 *
 * A checker's meaning is a fixed contract tied to its name. A bug fix reaches
 * every copied preset; a change in meaning ships under a new name, which is
 * why the scheme carries no version.
 */

import { GIT_CONDITION_CHECKERS } from "./GitConditionCheckers";

/** The script prefix that selects a built-in checker. */
export const CTRLYOKE_SCRIPT_SCHEME = "ctrlyoke:";

/** What a checker is given: the same facts a shell script would see. */
export interface ConditionCheckerContext {
  /** The execution directory a shell script would run in. */
  cwd: string;
  /** The commit `HEAD` pointed at when the step started; unset when there is none. */
  startHead?: string;
  /** The preset params (what a shell script reads as environment variables). */
  params: Readonly<Record<string, string>>;
  /** The environment a shell script would receive, minus the host's own. */
  env: Readonly<Record<string, string>>;
  /** Milliseconds the checker may run. The evaluator enforces it. */
  timeoutMs: number;
  /** Aborted when the timeout elapses or the evaluator is disposed. */
  signal: AbortSignal;
}

/** The result a script would produce. */
export interface ConditionCheckerResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type ConditionChecker = (
  context: ConditionCheckerContext
) => Promise<ConditionCheckerResult>;

/** A set of checkers by name. */
export type ConditionCheckerRegistry = Readonly<
  Record<string, ConditionChecker>
>;

/**
 * Every checker ctrlyoke ships. Add an entry here to add a checker; names are
 * permanent once released.
 */
export const BUILT_IN_CONDITION_CHECKERS: ConditionCheckerRegistry = {
  ...GIT_CONDITION_CHECKERS,
};

/**
 * The checker name in a `ctrlyoke:<name>` script, or `undefined` when the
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

/** The checker registered under `name`, if any. */
export function findChecker(
  name: string,
  registry: ConditionCheckerRegistry = BUILT_IN_CONDITION_CHECKERS
): ConditionChecker | undefined {
  return Object.prototype.hasOwnProperty.call(registry, name)
    ? registry[name]
    : undefined;
}

/**
 * Why a `ctrlyoke:` script cannot run, or `undefined` when it can (or is not
 * a `ctrlyoke:` script at all). Shared by the load-time warning and the
 * run-time error so both say the same thing.
 */
export function describeCheckerProblem(
  script: string,
  registry: ConditionCheckerRegistry = BUILT_IN_CONDITION_CHECKERS
): string | undefined {
  if (!isCheckerScript(script)) return undefined;
  const name = parseCheckerReference(script);
  if (name === undefined) {
    return `'${script.trim()}' is not a valid built-in check reference; use ${CTRLYOKE_SCRIPT_SCHEME}<name>.`;
  }
  if (findChecker(name, registry)) return undefined;
  const known = Object.keys(registry);
  return `unknown built-in check '${CTRLYOKE_SCRIPT_SCHEME}${name}'.${
    known.length > 0
      ? ` Available checks: ${known.map((n) => CTRLYOKE_SCRIPT_SCHEME + n).join(", ")}.`
      : ""
  }`;
}
