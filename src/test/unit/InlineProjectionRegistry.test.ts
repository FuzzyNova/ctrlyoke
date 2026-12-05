import { suite, test } from "mocha";
import * as assert from "assert";
import { InlineProjectionRegistry } from "../../core/orchestration/InlineProjectionRegistry";
import type { InlineProjectionFrame } from "../../core/orchestration/InlineProjectionRegistry";
import type { WorkflowViewAddress } from "../../types/CtrlYokeTypes";

suite("InlineProjectionRegistry frame removal", () => {
  for (const action of [
    "pop",
    "clear",
    "drop",
    "moved",
    "reinstall",
  ] as const) {
    test(`${action} leaves no inline address without frames`, () => {
      const base = { kind: "draft", workflowKey: "wf" } as any;
      let address: WorkflowViewAddress | null = base;
      const registry = new InlineProjectionRegistry({
        getViewAddress: () => address,
        setViewAddress: (_client, value) => {
          address = value;
        },
        getViewedWorkflowId: () => null,
      });
      registry.push("client", {
        base,
        inlinePath: ["s1"],
        committed: true,
        session: {} as any,
      } as InlineProjectionFrame);
      if (action === "pop") registry.popTo("client", 0);
      if (action === "clear") registry.clear("client");
      if (action === "drop") registry.dropClient("client");
      if (action === "moved") {
        address = {
          kind: "inline",
          workflowKey: base.workflowKey,
          base,
          inlinePath: ["other"],
        };
        registry.frames("client");
      }
      if (action === "reinstall") registry.reinstall("client", []);
      assert.deepStrictEqual(address, base);
      assert.strictEqual(registry.hasFrames("client"), false);
    });
  }
  test("restores only the stack snapshotted before a rebind", () => {
    const base = { kind: "draft", workflowKey: "wf" } as any;
    let address: WorkflowViewAddress | null = base;
    const registry = new InlineProjectionRegistry({
      getViewAddress: () => address,
      setViewAddress: (_, value) => {
        address = value;
      },
      getViewedWorkflowId: () => null,
    });
    const frame = {
      base,
      inlinePath: ["s1"],
      committed: true,
      session: {} as InlineProjectionFrame["session"],
    } as InlineProjectionFrame;
    registry.push("client", frame);
    const snapshot = registry.snapshot("client");
    address = base;
    registry.frames("client"); // rebind discards the temporarily stale stack
    registry.restoreAfterRebind("client", snapshot);
    assert.strictEqual(registry.top("client"), frame);
    const closed = registry.snapshot("client");
    address = base;
    registry.frames("client");
    registry.popTo("client", 0); // another message closes it during the await
    registry.restoreAfterRebind("client", closed);
    assert.strictEqual(registry.hasFrames("client"), false);
    registry.push("client", frame);
    const replaced = registry.snapshot("client");
    registry.reinstall("client", [{ ...frame, inlinePath: ["s2"] }]);
    address = base;
    registry.restoreAfterRebind("client", replaced);
    assert.deepStrictEqual(address, base);
  });

  test("drops the client's revision when it disconnects", () => {
    const base = { kind: "draft", workflowKey: "wf" } as any;
    let address: WorkflowViewAddress | null = base;
    const registry = new InlineProjectionRegistry({
      getViewAddress: () => address,
      setViewAddress: (_, value) => {
        address = value;
      },
      getViewedWorkflowId: () => null,
    });
    registry.clear("client");
    registry.dropClient("client");
    expectRevision(registry, "client");
  });
});

function expectRevision(registry: InlineProjectionRegistry, clientId: string) {
  assert.strictEqual(registry.snapshot(clientId).revision, 0);
}
