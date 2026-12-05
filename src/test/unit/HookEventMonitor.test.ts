import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { HookEventMonitor } from "../../core/harness/shared/HookEventMonitor";
import type { HookArtifact } from "../../core/notifications/NotificationEventFactory";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const RUN_ID = "run-order";

function writeArtifact(
  dir: string,
  fileName: string,
  timestamp: number,
  nativeHookEvent: string
): void {
  const artifact: HookArtifact = {
    runId: RUN_ID,
    timestamp,
    workflowId: "wf",
    workflowName: "wf",
    promptIndex: 0,
    promptName: "step",
    hookEvent: "preToolUse",
    nativeHookEvent,
    harnessId: "claude-cli",
    rawHookData: {},
  };
  fs.writeFileSync(path.join(dir, fileName), JSON.stringify(artifact));
}

suite("HookEventMonitor", () => {
  let dir: string;

  setup(() => {
    dir = makeTempDir("ctrlyoke-hook-monitor-");
  });

  teardown(() => {
    removeTempDir(dir);
  });

  test("dispatches one poll's artifacts in timestamp order, not directory order", () => {
    // File names sort opposite to the timestamps, so neither name order nor
    // creation order can produce the expected sequence by accident.
    writeArtifact(dir, `${RUN_ID}-hook-a.json`, 3000, "third");
    writeArtifact(dir, `${RUN_ID}-hook-b.json`, 2000, "second");
    writeArtifact(dir, `${RUN_ID}-hook-c.json`, 1000, "first");

    const seen: string[] = [];
    const monitor = new HookEventMonitor({
      runId: RUN_ID,
      notifyDir: dir,
      onArtifact: (artifact) => seen.push(artifact.nativeHookEvent),
    });
    // stop() drains synchronously with a final poll.
    monitor.stop();

    assert.deepStrictEqual(seen, ["first", "second", "third"]);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
  });
});
