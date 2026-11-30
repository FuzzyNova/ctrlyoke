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
});
