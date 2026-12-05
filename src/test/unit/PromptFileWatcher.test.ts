import * as assert from "assert";
import * as path from "path";
import { suite, test } from "mocha";
import { PromptFileWatcher } from "../../core/orchestration/PromptFileWatcher";
import type { PromptFileWatcherQueue } from "../../core/orchestration/PromptFileWatcher";
import type { QueueState } from "../../types/CtrlYokeTypes";
import type { FileWatcher, FileWatcherFactory } from "../../core/HostPorts";
import { EXECUTION_STATES } from "../../types/DashboardConstants";

class TestQueue implements PromptFileWatcherQueue {
  constructor(
    private readonly state: Pick<QueueState, "status" | "workingFilePath">
  ) {}
  getState() {
    return this.state;
  }
  onDidChangeState() {
    return { dispose() {} };
  }
}

class TestFileWatcher implements FileWatcher {
  private changeListener?: (filePath: string) => void;

  onDidCreate(): { dispose(): void } {
    return { dispose() {} };
  }

  onDidChange(listener: (filePath: string) => void): { dispose(): void } {
    this.changeListener = listener;
    return { dispose: () => (this.changeListener = undefined) };
  }

  onDidDelete(): { dispose(): void } {
    return { dispose() {} };
  }

  dispose(): void {
    this.changeListener = undefined;
  }

  async change(filePath: string): Promise<void> {
    this.changeListener?.(filePath);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** One watcher per file, so a test can fire a change on a chosen path. */
class WatcherSet {
  readonly watchers = new Map<string, TestFileWatcher>();
  readonly factory: FileWatcherFactory = {
    create: () => new TestFileWatcher(),
    createForFile: (filePath: string) => {
      const watcher = new TestFileWatcher();
      this.watchers.set(filePath, watcher);
      return watcher;
    },
  };
}

suite("PromptFileWatcher", () => {
  test("reloads a joined child when its root run file or run.json changes", async () => {
    const dir = path.join(path.sep, "workspace");
    const workingFilePath = path.join(dir, "child", "workflow.ctrlyoke.json");
    const rootPath = path.join(dir, "workflow.ctrlyoke.json");
    const statePath = path.join(dir, "child", "run.json");
    const set = new WatcherSet();
    const queue = new TestQueue({
      status: EXECUTION_STATES.RUNNING,
      workingFilePath,
    });
    const watcher = new PromptFileWatcher(queue, undefined, set.factory, () => [
      dir,
    ]);
    const reloaded: string[] = [];
    watcher.setupFileWatcher(
      workingFilePath,
      async (filePath) => {
        reloaded.push(filePath);
      },
      () => undefined,
      () => [rootPath, statePath]
    );
    try {
      await set.watchers.get(rootPath)!.change(rootPath);
      await set.watchers.get(statePath)!.change(statePath);
      // Each reload re-reads the child through its own working file path.
      assert.deepStrictEqual(reloaded, [workingFilePath, workingFilePath]);
    } finally {
      watcher.dispose();
    }
    // A disposed watcher stops listening to the companions too.
    await set.watchers.get(rootPath)!.change(rootPath);
    assert.strictEqual(reloaded.length, 2);
  });

  test("a run with no companion files watches only its working file", () => {
    const workingFilePath = path.join(path.sep, "workspace", "working.json");
    const set = new WatcherSet();
    const queue = new TestQueue({
      status: EXECUTION_STATES.RUNNING,
      workingFilePath,
    });
    const watcher = new PromptFileWatcher(queue, undefined, set.factory, () => [
      path.dirname(workingFilePath),
    ]);
    watcher.setupFileWatcher(
      workingFilePath,
      async () => undefined,
      () => undefined,
      () => []
    );
    try {
      assert.deepStrictEqual([...set.watchers.keys()], [workingFilePath]);
    } finally {
      watcher.dispose();
    }
  });

  test("reloads MCP appends while an execution is pausing", async () => {
    const workingFilePath = path.join(path.sep, "workspace", "working.json");
    const fileWatcher = new TestFileWatcher();
    const factory: FileWatcherFactory = {
      create: () => fileWatcher,
      createForFile: () => fileWatcher,
    };
    const queue = new TestQueue({
      status: EXECUTION_STATES.PAUSING,
      workingFilePath,
    });
    const watcher = new PromptFileWatcher(queue, undefined, factory, () => [
      path.dirname(workingFilePath),
    ]);
    const reloaded: string[] = [];
    watcher.setupFileWatcher(
      workingFilePath,
      async (filePath) => {
        reloaded.push(filePath);
      },
      () => undefined
    );

    try {
      await fileWatcher.change(workingFilePath);
      assert.deepStrictEqual(reloaded, [workingFilePath]);
    } finally {
      watcher.dispose();
    }
  });
});
