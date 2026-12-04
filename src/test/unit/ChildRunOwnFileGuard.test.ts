import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test } from "mocha";

const REPOSITORY_ROOT = path.resolve(__dirname, "../../..");

/** No production caller may build a child's former definition-file path. */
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
  test("no production caller builds a child's own run file path", () => {
    const offenders: string[] = [];
    for (const file of productionSources(path.join(REPOSITORY_ROOT, "src"))) {
      const lines = fs
        .readFileSync(path.join(REPOSITORY_ROOT, file), "utf8")
        .split("\n");
      lines.forEach((line, index) => {
        if (OWN_FILE_CALL.test(line) && !line.startsWith("export function "))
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
