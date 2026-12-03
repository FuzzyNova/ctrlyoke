import { describe, it, expect } from "vitest";
import {
  deriveRoute,
  normalizeRoute,
  parseRoute,
  routeForAddress,
  routeViewAddress,
  routesEqual,
  sameNavigation,
  serializeRoute,
  type Route,
  type RouteSourceState,
} from "@/navigation/route";

const DRAFT = { workflowKey: "demo" as never, kind: "draft" as const };
const RUN = {
  workflowKey: "demo" as never,
  kind: "run" as const,
  runRef: "run-2026-07-20T10-30-00-000Z" as never,
};

describe("workflow run routes", () => {
  it("parses a stable promoted-run address", () => {
    expect(
      parseRoute("?workflowKey=demo&runRef=run-2026-07-20T10-30-00-000Z")
    ).toEqual({ workflow: RUN });
  });

  it("parses a lineage draft when no run ref is present", () => {
    expect(parseRoute("?workflowKey=demo")).toEqual({ workflow: DRAFT });
  });

  it("serializes a stable address while preserving the token", () => {
    const params = new URLSearchParams(
      serializeRoute({ workflow: RUN }, "?token=t")
    );
    expect(params.get("token")).toBe("t");
    expect(params.get("workflowKey")).toBe("demo");
    expect(params.get("runRef")).toBe(RUN.runRef);
    expect(params.get("workflow")).toBeNull();
  });

  it.each<Route>([
    {},
    { workflow: DRAFT },
    { workflow: RUN, viewer: "explorer", file: "src/a.ts" },
    { viewer: "sourceControl", ref: "~diff" },
    { viewer: "search" },
    { workflow: RUN, viewer: "search" },
    {
      viewer: "search",
      searchQuery: "use state",
      searchScope: "content",
      searchIncludeGitIgnored: true,
      searchRepo: "repo-2",
    },
  ])("round-trips %o", (route) => {
    expect(parseRoute(serializeRoute(route, "?token=t"))).toEqual(
      normalizeRoute(route)
    );
  });

  it("distinguishes runs in the same lineage", () => {
    expect(
      sameNavigation(RUN ? { workflow: RUN } : {}, {
        workflow: { ...RUN, runRef: "run-2026-07-20T10-31-00-000Z" as never },
      })
    ).toBe(false);
  });

  it("gives the search tab its own url token", () => {
    // Serializing search as another tab's token would silently switch tabs on
    // reload or back/forward.
    expect(
      new URLSearchParams(serializeRoute({ viewer: "search" }, "")).get(
        "viewer"
      )
    ).toBe("search");
    expect(parseRoute("?viewer=search")).toEqual({ viewer: "search" });
  });

  it("serializes the shareable search state", () => {
    const params = new URLSearchParams(
      serializeRoute({
        viewer: "search",
        searchQuery: "use state",
        searchScope: "content",
        searchIncludeGitIgnored: true,
        searchRepo: "repo-2",
      })
    );

    expect(params.get("query")).toBe("use state");
    expect(params.get("scope")).toBe("content");
    expect(params.get("includeGitIgnored")).toBe("true");
    expect(params.get("repo")).toBe("repo-2");
  });

  it("drops file/dir/ref location fields on the search tab", () => {
    expect(
      normalizeRoute({
        viewer: "search",
        file: "src/a.ts",
        dir: "src",
        ref: "~diff",
      })
    ).toEqual({ viewer: "search" });
  });

  it("normalizes nested viewer fields", () => {
    expect(
      normalizeRoute({
        viewer: "sourceControl",
        file: "src/a.ts",
        dir: "src",
        lines: [1, 2],
      })
    ).toEqual({ viewer: "sourceControl", file: "src/a.ts" });
  });

  it("includes line ranges in structural equality but not navigation equality", () => {
    const a: Route = { viewer: "explorer", file: "src/a.ts", lines: [1, 2] };
    const b: Route = { viewer: "explorer", file: "src/a.ts" };
    expect(routesEqual(a, b)).toBe(false);
    expect(sameNavigation(a, b)).toBe(true);
  });
});

describe("deriveRoute", () => {
  const base: RouteSourceState = {
    displayedViewAddress: null,
    isOpen: false,
    activeTab: "explorer",
    selectedFilePath: null,
    explorerPath: "",
    selectedDiffPath: null,
    diffRef: null,
  };

  it("derives the stable selected run", () => {
    expect(deriveRoute({ ...base, displayedViewAddress: RUN })).toEqual({
      workflow: RUN,
    });
  });

  it("derives workspace viewer state alongside the address", () => {
    expect(
      deriveRoute({
        ...base,
        displayedViewAddress: DRAFT,
        isOpen: true,
        selectedFilePath: "src/a.ts",
      })
    ).toEqual({ workflow: DRAFT, viewer: "explorer", file: "src/a.ts" });
  });

  it("derives the active search state", () => {
    expect(
      deriveRoute({
        ...base,
        isOpen: true,
        activeTab: "search",
        searchQuery: "use state",
        searchScope: "content",
        searchIncludeGitIgnored: true,
        searchRepo: "repo-2",
      })
    ).toEqual({
      viewer: "search",
      searchQuery: "use state",
      searchScope: "content",
      searchIncludeGitIgnored: true,
      searchRepo: "repo-2",
    });
  });
});

describe("references routes", () => {
  const ORIGIN = {
    path: "src/hooks/useMediaQuery.ts",
    line: 42,
    character: 16,
  };

  it("round-trips the references origin with a 1-based column", () => {
    const search = serializeRoute({
      viewer: "explorer",
      file: "src/App.tsx",
      lines: [12, 12],
      references: ORIGIN,
    });
    expect(new URLSearchParams(search).get("refs")).toBe(
      "src/hooks/useMediaQuery.ts:42:17"
    );
    expect(parseRoute(search)).toEqual({
      viewer: "explorer",
      file: "src/App.tsx",
      lines: [12, 12],
      references: ORIGIN,
    });
  });

  it("parses paths that contain colons and rejects malformed origins", () => {
    expect(parseRoute("?viewer=explorer&refs=a:b.ts:3:1").references).toEqual({
      path: "a:b.ts",
      line: 3,
      character: 0,
    });
    expect(
      parseRoute("?viewer=explorer&refs=a.ts:3").references
    ).toBeUndefined();
    expect(
      parseRoute("?viewer=explorer&refs=a.ts:0:1").references
    ).toBeUndefined();
  });

  it("keeps references only on the explorer tab", () => {
    expect(
      normalizeRoute({ viewer: "sourceControl", references: ORIGIN })
    ).toEqual({ viewer: "sourceControl" });
  });

  it("treats the selected reference line as part of the navigation", () => {
    const first: Route = {
      viewer: "explorer",
      file: "src/App.tsx",
      lines: [12, 12],
      references: ORIGIN,
    };
    const second: Route = { ...first, lines: [30, 30] };
    expect(sameNavigation(first, second)).toBe(false);
    expect(sameNavigation(first, { ...first, references: undefined })).toBe(
      false
    );
  });
});

describe("deriveRoute references", () => {
  const ORIGIN = { path: "src/a.ts", line: 3, character: 4 };
  const base: RouteSourceState = {
    displayedViewAddress: null,
    isOpen: true,
    activeTab: "explorer",
    selectedFilePath: "src/b.ts",
    explorerPath: "src",
    selectedDiffPath: null,
    diffRef: null,
    referencesOrigin: ORIGIN,
  };

  it("derives the selected reference as the line range of its file", () => {
    expect(
      deriveRoute({
        ...base,
        referenceSelection: { path: "src/b.ts", line: 9 },
      })
    ).toEqual({
      viewer: "explorer",
      file: "src/b.ts",
      lines: [9, 9],
      references: ORIGIN,
    });
  });

  it("omits the line range once another file is open", () => {
    expect(
      deriveRoute({
        ...base,
        referenceSelection: { path: "src/c.ts", line: 9 },
      })
    ).toEqual({ viewer: "explorer", file: "src/b.ts", references: ORIGIN });
  });
});

describe("inline projection routes", () => {
  const INLINE_DRAFT = {
    workflowKey: "demo" as never,
    kind: "inline" as const,
    base: DRAFT,
    inlinePath: ["step-uuid", "p2"],
  };
  const INLINE_RUN = { ...INLINE_DRAFT, base: RUN };

  it("serializes the chain below its base and parses it back", () => {
    const route = routeForAddress(INLINE_RUN);
    expect(route).toEqual({ workflow: RUN, inline: "step-uuid/p2" });

    const search = serializeRoute(route, "?token=t");
    const params = new URLSearchParams(search);
    expect(params.get("workflowKey")).toBe("demo");
    expect(params.get("runRef")).toBe(RUN.runRef);
    expect(params.get("inline")).toBe("step-uuid/p2");
    expect(params.get("token")).toBe("t");

    const parsed = parseRoute(search);
    expect(parsed).toEqual({ workflow: RUN, inline: "step-uuid/p2" });
    expect(routeViewAddress(parsed)).toEqual(INLINE_RUN);
  });

  it("derives the base plus chain from an INLINE displayed address, never flattening a run base to a draft", () => {
    const source: RouteSourceState = {
      displayedViewAddress: INLINE_RUN,
      isOpen: false,
      activeTab: "explorer",
      selectedFilePath: null,
      explorerPath: "",
      selectedDiffPath: null,
      diffRef: null,
    };
    expect(deriveRoute(source)).toEqual({
      workflow: RUN,
      inline: "step-uuid/p2",
    });
  });

  it("stops the chain at the last committed frame", () => {
    const pending = { ...INLINE_DRAFT, inlinePath: ["step-uuid", "pending-2"] };
    expect(routeForAddress(pending)).toEqual({
      workflow: DRAFT,
      inline: "step-uuid",
    });
    expect(
      routeForAddress({ ...INLINE_DRAFT, inlinePath: ["pending-1"] })
    ).toEqual({ workflow: DRAFT });
  });

  it("is a distinct navigation from its base", () => {
    expect(
      sameNavigation(
        { workflow: DRAFT, inline: "step-uuid" },
        { workflow: DRAFT }
      )
    ).toBe(false);
    expect(
      routesEqual(
        { workflow: DRAFT, inline: "step-uuid" },
        { workflow: DRAFT, inline: "step-uuid" }
      )
    ).toBe(true);
  });

  it("ignores an unreadable chain and a chain with no workflow", () => {
    expect(parseRoute("?workflowKey=demo&inline=a//b")).toEqual({
      workflow: DRAFT,
    });
    expect(normalizeRoute({ inline: "a" } as Route)).toEqual({});
  });
});

describe("inline child selections", () => {
  it("round trips levels and drops unreadable selections", () => {
    const address = {
      workflowKey: RUN.workflowKey,
      kind: "inline" as const,
      base: RUN,
      inlinePath: ["p1", "finalStep"],
      levels: [{ attempt: 2 }, { pass: 3, attempt: 1 }],
    };
    const route = routeForAddress(address);
    expect(routeViewAddress(parseRoute(serializeRoute(route)))).toEqual(
      address
    );
    expect(
      parseRoute(
        `?workflowKey=demo&runRef=${RUN.runRef}&inline=p1%2FfinalStep&levels=2%2Fbad`
      ).levels
    ).toBeUndefined();
  });
});
