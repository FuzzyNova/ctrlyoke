import { writeJoinedRunFileFixture } from "../helpers/childRunTree";
import type { WorkingFile } from "../../types/CtrlYokeTypes";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import {
  inlineAddressOf,
  resolve,
} from "../../core/orchestration/InlineChildRunResolver";
import {
  INLINE_CHILD_RUN_NOTICES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type {
  RunRef,
  WorkflowKey,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeChildRunFixture } from "../helpers/childRunTree";

suite("InlineChildRunResolver", () => {
  let root: string;
  const base = {
    workflowKey: "workflow" as WorkflowKey,
    runRef: "run-2026-07-20T10-30-00-000Z" as RunRef,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  };
  const id = "3f9c2a1b-7d4e-4000-8000-000000000001";
  const segment = "3f9c2a1b7d4e";
  const address: Extract<WorkflowViewAddress, { kind: "inline" }> = {
    workflowKey: base.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base,
    inlinePath: [id],
  };
  async function write(
    child: { segment: string; attempt: number }[],
    value: unknown
  ) {
    if (child.length) {
      await fs.rm(
        WorkflowPaths.childRunStatePath(
          root,
          WorkflowPaths.childAddressOf(base, child)
        ),
        { force: true }
      );
      await writeChildRunFixture({
        stateRoot: root,
        workflowKey: base.workflowKey,
        runRef: base.runRef,
        child,
        runFileOnly: true,
        stateOnly: true,
      });
    }
    const target = child.length
      ? WorkflowPaths.childAddressOf(base, child)
      : base;
    const file = WorkflowPaths.runAddressFilePath(root, target);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const content = value as WorkingFile;
    content.steps = content.steps?.map((step) =>
      Object.assign({ prompt: "fixture" }, step)
    );
    if (content.finalStep)
      content.finalStep = Object.assign(
        { prompt: "fixture" },
        content.finalStep
      );
    await writeJoinedRunFileFixture(file, content);
  }
  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "inline-resolver-"));
  });
  teardown(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  test("recorded attempt, rewind, fallback, nested and reverse address", async () => {
    await write([], {
      steps: [{ _runtime: { stepId: id, childRun: { attempt: 1 } } }],
    });
    await write([{ segment, attempt: 1 }], {
      steps: [{ _runtime: { stepId: "p2", childRun: { attempt: 1 } } }],
    });
    await write([{ segment, attempt: 2 }], { steps: [] });
    await write(
      [
        { segment, attempt: 1 },
        { segment: "p2", attempt: 1 },
      ],
      { steps: [] }
    );
    const resolved = await resolve(root, {
      ...address,
      inlinePath: [id, "p2"],
    });
    assert.deepStrictEqual(
      resolved.runAddress?.child.map((e) => e.attempt),
      [1, 1]
    );
    const reverse = await inlineAddressOf(root, resolved.runAddress!);
    assert.deepStrictEqual(reverse?.inlinePath, [id, "p2"]);
    assert.deepStrictEqual(
      (await resolve(root, reverse!)).runAddress,
      resolved.runAddress
    );
    const fallback = await resolve(root, {
      ...address,
      levels: [{ attempt: 3 }],
    });
    assert.strictEqual(
      fallback.notice,
      INLINE_CHILD_RUN_NOTICES.ATTEMPT_MISSING
    );
    assert.strictEqual(fallback.levels[0].selected, 1);
    await write([], { steps: [{ _runtime: { stepId: id } }] });
    assert.strictEqual((await resolve(root, address)).runAddress, undefined);
  });
  test("final passes, collision and unreadable files", async () => {
    await write([], {
      finalStep: {
        _runtime: { childRunsByPass: { 1: { attempt: 1 }, 2: { attempt: 1 } } },
      },
    });
    await write([{ segment: "final-2", attempt: 1 }], {});
    const final = { ...address, inlinePath: ["finalStep"] };
    assert.strictEqual((await resolve(root, final)).levels[0].pass, 2);
    const childFile = WorkflowPaths.runAddressFilePath(
      root,
      WorkflowPaths.childAddressOf(base, [{ segment: "final-2", attempt: 1 }])
    );
    await fs.writeFile(
      path.join(
        path.dirname(childFile),
        WorkflowPaths.CHILD_RUN_STATE_FILE_NAME
      ),
      "{"
    );
    assert.strictEqual(
      (await resolve(root, final)).notice,
      INLINE_CHILD_RUN_NOTICES.RUN_DELETED
    );
    await write([{ segment: "final-2", attempt: 1 }], {});
    assert.strictEqual(
      (await resolve(root, { ...final, levels: [{ pass: 3 }] })).runAddress,
      undefined
    );
    // A recorded attempt that was deleted is not replaced by an older one.
    await write([], {
      finalStep: { _runtime: { childRunsByPass: { 2: { attempt: 3 } } } },
    });
    const deleted = await resolve(root, { ...final, levels: [{ pass: 2 }] });
    assert.strictEqual(deleted.runAddress, undefined);
    assert.strictEqual(deleted.notice, INLINE_CHILD_RUN_NOTICES.RUN_DELETED);
    await write([], { finalStep: { _runtime: {} } });
    const explicit = await resolve(root, {
      ...final,
      levels: [{ pass: 2, attempt: 1 }],
    });
    assert.strictEqual(explicit.runAddress?.child[0].attempt, 1);
    assert.strictEqual(
      (await resolve(root, { ...final, levels: [{ pass: 2 }] })).runAddress
        ?.child[0].attempt,
      1
    );
    assert.strictEqual((await resolve(root, final)).runAddress, undefined);
    await write([], {
      steps: [
        { _runtime: { stepId: id } },
        { _runtime: { stepId: "3f9c2a1b-7d4e-4000-8000-000000000002" } },
      ],
    });
    assert.strictEqual(
      (await resolve(root, address)).notice,
      INLINE_CHILD_RUN_NOTICES.RUN_DELETED
    );
    await fs.writeFile(WorkflowPaths.runAddressFilePath(root, base), "{");
    assert.strictEqual(
      (await resolve(root, address)).notice,
      INLINE_CHILD_RUN_NOTICES.RUN_DELETED
    );
  });
});
