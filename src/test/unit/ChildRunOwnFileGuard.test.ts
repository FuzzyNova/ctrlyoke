import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test } from "mocha";

const REPOSITORY_ROOT = path.resolve(__dirname, "../../..");

/**
 * Design §8 (phase 5): a child run's own `workflow.ctrlyoke.json` exists only
 * for a legacy self-contained child, which is display-only. Nothing outside
 * these files may build that path: `ChildRunStore`'s legacy display reads,
 * the definition-anchor path arithmetic, and `WorkflowPaths` itself.
 */
const ALLOWED_FILES: ReadonlyMap<string, string> = new Map([
  [
    "src/core/orchestration/ChildRunStore.ts",
    "Legacy display reads, and root run files by address.",
  ],
  [
    "src/utils/RunDefinitionAnchor.ts",
    "A child's anchor path is derived from its address's file path.",
  ],
  ["src/utils/WorkflowPaths.ts", "Defines and parses the path."],
]);

const OWN_FILE_CALL = /\b(?:runAddressFilePath|childRunFilePath)\s*\(/;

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
  test("only the legacy display reads and anchor arithmetic build a child's own run file path", () => {
    const offenders: string[] = [];
    for (const file of productionSources(path.join(REPOSITORY_ROOT, "src"))) {
      if (ALLOWED_FILES.has(file)) continue;
      const lines = fs
        .readFileSync(path.join(REPOSITORY_ROOT, file), "utf8")
        .split("\n");
      lines.forEach((line, index) => {
        if (OWN_FILE_CALL.test(line))
          offenders.push(`${file}:${index + 1}: ${line.trim()}`);
      });
    }
    assert.deepStrictEqual(
      offenders,
      [],
      "Use WorkflowPaths.runStatePath (a run's writable state) or ChildRunStore.displayFilePathOf (a file a reader names)"
    );
  });
});
