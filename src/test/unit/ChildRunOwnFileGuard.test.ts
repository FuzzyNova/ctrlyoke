import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test } from "mocha";

const REPOSITORY_ROOT = path.resolve(__dirname, "../../..");

/**
 * No production code may build a child's former definition-file path. The
 * path builders live in `src/test/helpers/childRunTree.ts` for tests that
 * fabricate an unreadable child, so this catches both a production helper of
 * the same name and a child directory joined with the working file name.
 */
const OWN_FILE_CALL = /\b(?:runAddressFilePath|childRunFilePath)\s*\(/;
const CHILD_DIR_CALL = /\b(?:childRunDir|runAddressDir)\s*\(/;
const WORKING_FILE_NAME_REFERENCE = /\bWORKING_FILE_NAME\b/;
/** Lines a `path.join(childRunDir(…), WORKING_FILE_NAME)` can span. */
const STATEMENT_WINDOW = 4;
const WORKFLOW_PATHS_SOURCE = "src/utils/WorkflowPaths.ts";

function* productionSources(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const relative = path.relative(REPOSITORY_ROOT, full).replace(/\\/g, "/");
    if (entry.isDirectory()) {
      if (relative === "src/test" || relative === "src/ui/webview-react")
        continue;
      yield* productionSources(full);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      yield relative;
    }
  }
}

suite("child run own-file guard (design §8)", () => {
  test("no production caller builds a child's own run file path", () => {
    const offenders: string[] = [];
    for (const file of productionSources(path.join(REPOSITORY_ROOT, "src"))) {
      // `WorkflowPaths` only compares a parsed address with a file path.
      if (file === WORKFLOW_PATHS_SOURCE) continue;
      const lines = fs
        .readFileSync(path.join(REPOSITORY_ROOT, file), "utf8")
        .split("\n");
      lines.forEach((line, index) => {
        const window = lines.slice(index, index + STATEMENT_WINDOW).join("\n");
        if (
          OWN_FILE_CALL.test(line) ||
          (CHILD_DIR_CALL.test(line) &&
            WORKING_FILE_NAME_REFERENCE.test(window))
        )
          offenders.push(`${file}:${index + 1}: ${line.trim()}`);
      });
    }
    assert.deepStrictEqual(
      offenders,
      [],
      "Use WorkflowPaths.runStatePath for a run's state"
    );
  });
});
