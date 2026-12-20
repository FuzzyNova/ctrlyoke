/**
 * The git-based built-in checkers behind the Tier 1 condition presets.
 *
 * Each prints nothing on pass and a short reason on fail (stdout) with exit
 * code 0; only a check that could not run at all throws. Git runs through
 * `execGit` with `LC_ALL=C`, so the output this module parses is never
 * localized. No `vscode` imports: the CLI and hosted server load this too.
 */
import * as fs from "fs";
import {
  execGit,
  gitPath,
  gitProbeEnv,
  isNotGitRepositoryError,
} from "../../utils/GitUtils";
import type {
  ConditionChecker,
  ConditionCheckerContext,
  ConditionCheckerResult,
} from "./BuiltInCheckers";
import {
  BUILT_IN_CHECKER_NAMES,
  type BuiltInCheckerName,
} from "../../types/BuiltInConditionCheckers";

/** The empty tree's object name: the baseline when a step has no start commit. */
export const GIT_EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const SHORT_SHA_LENGTH = 7;

/** In-progress operations: a file in the git dir, or a directory, and what it means. */
const GIT_OPERATION_MARKERS: readonly {
  name: string;
  directory: boolean;
  description: string;
}[] = [
  { name: "MERGE_HEAD", directory: false, description: "a merge" },
  { name: "REBASE_HEAD", directory: false, description: "a rebase" },
  { name: "CHERRY_PICK_HEAD", directory: false, description: "a cherry-pick" },
  { name: "REVERT_HEAD", directory: false, description: "a revert" },
  { name: "rebase-merge", directory: true, description: "a rebase" },
  { name: "rebase-apply", directory: true, description: "a rebase or git am" },
];

function pass(): ConditionCheckerResult {
  return { stdout: "", stderr: "", exitCode: 0 };
}

function fail(reason: string): ConditionCheckerResult {
  return { stdout: `${reason.trimEnd()}\n`, stderr: "", exitCode: 0 };
}

function runGit(
  context: ConditionCheckerContext,
  args: readonly string[]
): Promise<{ stdout: string; stderr: string }> {
  return execGit(args, {
    cwd: context.cwd,
    env: gitProbeEnv(),
    signal: context.signal,
  });
}

/** Whether `cwd` is inside a git repository; any other git failure propagates. */
async function isGitRepository(
  context: ConditionCheckerContext
): Promise<boolean> {
  try {
    await runGit(context, ["rev-parse", "--git-dir"]);
    return true;
  } catch (error) {
    if (isNotGitRepositoryError(error)) return false;
    throw error;
  }
}

function notARepository(
  context: ConditionCheckerContext
): ConditionCheckerResult {
  return fail(`${context.cwd} is not a git repository.`);
}

async function porcelainStatus(
  context: ConditionCheckerContext
): Promise<string> {
  const { stdout } = await runGit(context, ["status", "--porcelain"]);
  return stdout.trimEnd();
}

/** The commit `HEAD` names now, or `undefined` in a repository with no commits. */
async function currentHead(
  context: ConditionCheckerContext
): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(context, [
      "rev-parse",
      "--verify",
      "--quiet",
      "HEAD^{commit}",
    ]);
    return stdout.trim() || undefined;
  } catch (error) {
    // `--verify --quiet` exits 1 with no output when HEAD does not resolve.
    if ((error as { code?: unknown }).code === 1) return undefined;
    throw error;
  }
}

const shortSha = (sha: string): string => sha.slice(0, SHORT_SHA_LENGTH);

const madeCommits: ConditionChecker = async (context) => {
  if (!(await isGitRepository(context))) return notARepository(context);
  const [dirty, head] = await Promise.all([
    porcelainStatus(context),
    currentHead(context),
  ]);
  const problems: string[] = [];
  if (context.startHead) {
    if (head === context.startHead) {
      problems.push(
        `No new commit since ${shortSha(context.startHead)}: HEAD has not moved.`
      );
    }
  } else if (!head) {
    problems.push("No commit exists yet.");
  }
  if (dirty) problems.push(`Uncommitted changes:\n${dirty}`);
  return problems.length > 0 ? fail(problems.join("\n")) : pass();
};

const cleanTree: ConditionChecker = async (context) => {
  if (!(await isGitRepository(context))) return notARepository(context);
  const dirty = await porcelainStatus(context);
  return dirty ? fail(`Uncommitted changes:\n${dirty}`) : pass();
};

async function markerExists(
  context: ConditionCheckerContext,
  marker: (typeof GIT_OPERATION_MARKERS)[number]
): Promise<boolean> {
  const target = await gitPath(context.cwd, marker.name);
  if (!target) return false;
  try {
    const stat = await fs.promises.stat(target);
    return marker.directory ? stat.isDirectory() : stat.isFile();
  } catch {
    return false;
  }
}

const noGitOperation: ConditionChecker = async (context) => {
  if (!(await isGitRepository(context))) return notARepository(context);
  const found = await Promise.all(
    GIT_OPERATION_MARKERS.map((marker) => markerExists(context, marker))
  );
  const operations = [
    ...new Set(
      GIT_OPERATION_MARKERS.filter((_, i) => found[i]).map(
        (marker) => marker.description
      )
    ),
  ];
  return operations.length > 0
    ? fail(
        `Git is in the middle of ${operations.join(" and ")}. Finish or abort it first.`
      )
    : pass();
};

const CONFLICT_MARKER_REPORT = /:\d+: leftover conflict marker/;

const noConflictMarkers: ConditionChecker = async (context) => {
  if (!(await isGitRepository(context))) return notARepository(context);
  let output: string;
  try {
    ({ stdout: output } = await runGit(context, [
      "diff",
      "--check",
      "--no-ext-diff",
      context.startHead ?? GIT_EMPTY_TREE_SHA,
      "--",
    ]));
  } catch (error) {
    // `git diff --check` exits non-zero when it finds problems; that is a
    // finding, not a failure to run.
    const stdout = (error as { stdout?: unknown }).stdout;
    const code = (error as { code?: unknown }).code;
    if (typeof stdout !== "string" || typeof code !== "number") throw error;
    output = stdout;
  }
  const reports = output
    .split(/\r?\n/)
    .filter((line) => CONFLICT_MARKER_REPORT.test(line));
  return reports.length > 0
    ? fail(`Conflict markers found:\n${reports.join("\n")}`)
    : pass();
};

/** The Tier 1 checkers, registered by `BuiltInCheckers.ts`. */
export const GIT_CONDITION_CHECKERS: Readonly<
  Record<BuiltInCheckerName, ConditionChecker>
> = {
  [BUILT_IN_CHECKER_NAMES.MADE_COMMITS]: madeCommits,
  [BUILT_IN_CHECKER_NAMES.CLEAN_TREE]: cleanTree,
  [BUILT_IN_CHECKER_NAMES.NO_GIT_OPERATION]: noGitOperation,
  [BUILT_IN_CHECKER_NAMES.NO_CONFLICT_MARKERS]: noConflictMarkers,
};
