import { describe, expect, it } from "vitest";
import {
  INLINE_FRAME_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import {
  areWorkflowAddressesEqual,
  isRunShown,
  topInlineFrame,
  isTopRunModeFrameAddress,
  topInlineFrameMode,
  workflowRunAddress,
  workflowViewAddressKey,
} from "@utils/viewAddress";

describe("workflowRunAddress", () => {
  it("builds the run address of a summary with a run identity", () => {
    expect(
      workflowRunAddress({
        workflowKey: "workflow-1" as never,
        runRef: "run-1" as never,
      })
    ).toEqual({
      workflowKey: "workflow-1",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-1",
    });
  });

  it("returns null until the summary has both workflow key and run", () => {
    expect(workflowRunAddress({ workflowKey: "workflow-1" as never })).toBe(
      null
    );
    expect(workflowRunAddress({ runRef: "run-1" as never })).toBe(null);
  });
});

describe("workflowViewAddressKey", () => {
  it("uses the workflow and run reference for run addresses", () => {
    expect(
      workflowViewAddressKey({
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      })
    ).toBe("workflow-1:run:run-1");
  });

  it("uses the workflow key for draft addresses", () => {
    expect(
      workflowViewAddressKey({
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      })
    ).toBe("workflow-1:draft");
  });
});

describe("inline view addresses", () => {
  const base = {
    workflowKey: "workflow-1" as never,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
  } as const;
  const inline = (inlinePath: string[]) =>
    ({
      workflowKey: base.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base,
      inlinePath,
    }) as const;

  it("compares base and path, and never equals its base", () => {
    expect(
      areWorkflowAddressesEqual(inline(["s1", "p2"]), inline(["s1", "p2"]))
    ).toBe(true);
    expect(
      areWorkflowAddressesEqual(inline(["s1", "p2"]), inline(["s1", "p3"]))
    ).toBe(false);
    expect(areWorkflowAddressesEqual(inline(["s1"]), base)).toBe(false);
    expect(areWorkflowAddressesEqual(base, inline(["s1"]))).toBe(false);
  });

  it("keys a projection by its base and path", () => {
    expect(workflowViewAddressKey(inline(["s1", "p2"]))).toBe(
      "workflow-1:draft:inline:s1/p2"
    );
    expect(workflowViewAddressKey(inline(["s1"]))).not.toBe(
      workflowViewAddressKey(base)
    );
  });
});

describe("inline selection keys", () => {
  it("treats defaults equally and distinguishes selected attempts", () => {
    const base = {
      workflowKey: "w" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "r" as never,
    };
    const address = {
      workflowKey: base.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base,
      inlinePath: ["p1"],
    };
    expect(workflowViewAddressKey({ ...address, levels: [{}] })).toBe(
      workflowViewAddressKey(address)
    );
    expect(
      workflowViewAddressKey({ ...address, levels: [{ attempt: 2 }] })
    ).not.toBe(workflowViewAddressKey(address));
  });
});

describe("isRunShown", () => {
  const base = {
    workflowKey: "w" as never,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: "r" as never,
  };
  const inline = {
    workflowKey: base.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base,
    inlinePath: ["p1"],
  };

  it("is true for a run and for an inline address whose frame shows its run", () => {
    expect(isRunShown(base, undefined)).toBe(true);
    expect(isRunShown(inline, INLINE_FRAME_MODES.RUN)).toBe(true);
  });

  it("is false for a draft, for no address and for a frame showing its definition", () => {
    expect(
      isRunShown(
        { workflowKey: "w" as never, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
        undefined
      )
    ).toBe(false);
    expect(isRunShown(null, INLINE_FRAME_MODES.RUN)).toBe(false);
    expect(isRunShown(inline, INLINE_FRAME_MODES.DEFINITION)).toBe(false);
    expect(isRunShown(inline, undefined)).toBe(false);
  });

  it("reads the innermost frame's mode, a frame without one being a definition", () => {
    expect(topInlineFrameMode({ inlineFrames: [] })).toBeUndefined();
    expect(
      topInlineFrameMode({
        inlineFrames: [{ mode: INLINE_FRAME_MODES.RUN }, {}],
      })
    ).toBe(INLINE_FRAME_MODES.DEFINITION);
  });
});

describe("isTopRunModeFrameAddress", () => {
  const base = {
    workflowKey: "w" as never,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: "r" as never,
  };
  const inline = (levels?: Array<{ attempt: number }>) =>
    ({
      workflowKey: base.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base,
      inlinePath: ["p1"],
      ...(levels ? { levels } : {}),
    }) as never;

  it("matches only the top frame, in run mode, by address key", () => {
    const frames = [
      { mode: INLINE_FRAME_MODES.RUN, address: inline([{ attempt: 1 }]) },
    ];
    expect(
      isTopRunModeFrameAddress(
        { inlineFrames: frames },
        inline([{ attempt: 1 }])
      )
    ).toBe(true);
    expect(
      isTopRunModeFrameAddress(
        { inlineFrames: frames },
        inline([{ attempt: 2 }])
      )
    ).toBe(false);
    expect(isTopRunModeFrameAddress({ inlineFrames: [] }, inline())).toBe(
      false
    );
    expect(
      isTopRunModeFrameAddress(
        {
          inlineFrames: [
            { mode: INLINE_FRAME_MODES.DEFINITION, address: inline() },
          ],
        },
        inline()
      )
    ).toBe(false);
  });
});

describe("topInlineFrame", () => {
  it("is the last frame, or undefined with none", () => {
    expect(topInlineFrame({ inlineFrames: [] })).toBeUndefined();
    expect(topInlineFrame({ inlineFrames: [{ id: 1 }, { id: 2 }] })).toEqual({
      id: 2,
    });
  });
});
