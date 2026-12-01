import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  applyRoute,
  inlineCloseDepth,
  isApplyingRoute,
  routeInlineReachable,
} from "@/navigation/applyRoute";
import { MESSAGE_TYPES } from "@/types/messages";
import { useUiStore } from "@store/uiStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { openLanguageReferences } from "@utils/languageReferences";

vi.mock("@utils/languageReferences", () => ({
  openLanguageReferences: vi.fn(() => Promise.resolve()),
}));

const RUN = {
  workflowKey: "demo" as never,
  kind: "run" as const,
  runRef: "run-2026-07-20T10-30-00-000Z" as never,
};

function fakeVsCode() {
  return { postMessage: vi.fn() };
}

beforeEach(() => {
  vi.mocked(openLanguageReferences).mockClear();
  useWorkspaceViewerStore.getState().reset();
  useUiStore.setState({
    displayedViewAddress: null,
    runSummaries: [],
    executionRunRef: null,
  });
});

describe("applyRoute", () => {
  it("loads a stable run address", () => {
    const api = fakeVsCode();
    applyRoute({ workflow: RUN }, api);
    expect(useUiStore.getState().displayedViewAddress).toEqual(RUN);
    expect(api.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: RUN,
        requestId: expect.any(String),
      })
    );
  });

  it("does not reload the address already displayed", () => {
    useUiStore.setState({ displayedViewAddress: RUN });
    const api = fakeVsCode();
    applyRoute({ workflow: RUN }, api);
    expect(api.postMessage).not.toHaveBeenCalled();
  });

  it("opens the viewer on the search tab", () => {
    applyRoute(
      {
        viewer: "search",
        searchQuery: "use state",
        searchScope: "content",
        searchIncludeGitIgnored: true,
        searchRepo: "repo-2",
      },
      fakeVsCode()
    );
    const wv = useWorkspaceViewerStore.getState();
    expect(wv.isOpen).toBe(true);
    expect(wv.activeTab).toBe("search");
    expect(wv.searchQuery).toBe("use state");
    expect(wv.searchScope).toBe("content");
    expect(wv.searchIncludeGitIgnored).toBe(true);
    expect(wv.selectedRepoId).toBe("repo-2");
  });

  it("opens an explorer file and clears the guard afterwards", () => {
    applyRoute(
      { viewer: "explorer", file: "src/a.ts", lines: [3, 9] },
      fakeVsCode()
    );
    expect(useWorkspaceViewerStore.getState().pendingNavigation).toEqual({
      type: "file",
      filePath: "src/a.ts",
      startLine: 3,
      endLine: 9,
    });
    expect(isApplyingRoute()).toBe(false);
  });

  it("restores a references view with the route's line as its selection", () => {
    const origin = { path: "src/a.ts", line: 3, character: 4 };
    applyRoute(
      {
        viewer: "explorer",
        file: "src/b.ts",
        lines: [9, 9],
        references: origin,
      },
      fakeVsCode()
    );
    expect(openLanguageReferences).toHaveBeenCalledWith(origin, {
      path: "src/b.ts",
      line: 9,
    });
  });

  it("restores a references view with no selection when no line is set", () => {
    const origin = { path: "src/a.ts", line: 3, character: 4 };
    applyRoute(
      { viewer: "explorer", file: "src/a.ts", references: origin },
      fakeVsCode()
    );
    expect(openLanguageReferences).toHaveBeenCalledWith(origin, null);
  });

  it("clears references when the explorer route has none", () => {
    useWorkspaceViewerStore
      .getState()
      .showLanguageReferences({ path: "src/a.ts", line: 3, character: 4 });
    applyRoute({ viewer: "explorer", file: "src/a.ts" }, fakeVsCode());
    expect(useWorkspaceViewerStore.getState().languageReferences).toBeNull();
  });
});

describe("applyRoute inside an inline projection", () => {
  const BASE = { workflowKey: "demo" as never, kind: "draft" as const };
  const AT = (...inlinePath: string[]) => ({
    workflowKey: "demo" as never,
    kind: "inline" as const,
    base: BASE,
    inlinePath,
  });

  it("history Back to the base pops every frame instead of reloading it", () => {
    useUiStore.setState({ displayedViewAddress: AT("a", "p2") });
    const api = fakeVsCode();
    applyRoute({ workflow: BASE }, api);
    expect(api.postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: 0,
    });
  });

  it("history Back to an ancestor frame pops to its depth", () => {
    useUiStore.setState({ displayedViewAddress: AT("a", "p2", "p3") });
    const route = { workflow: BASE, inline: "a" };
    expect(inlineCloseDepth(route)).toBe(1);
    const api = fakeVsCode();
    applyRoute(route, api);
    expect(api.postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: 1,
    });
  });

  it("does nothing for the chain already open, and cannot reach one that is not", () => {
    useUiStore.setState({ displayedViewAddress: AT("a") });
    const api = fakeVsCode();
    applyRoute({ workflow: BASE, inline: "a" }, api);
    expect(api.postMessage).not.toHaveBeenCalled();
    expect(routeInlineReachable({ workflow: BASE, inline: "a" })).toBe(true);
    expect(routeInlineReachable({ workflow: BASE, inline: "a/p2" })).toBe(
      false
    );
    expect(inlineCloseDepth({ workflow: BASE, inline: "a/p2" })).toBeNull();
  });

  it("another workflow loads normally", () => {
    useUiStore.setState({ displayedViewAddress: AT("a") });
    const api = fakeVsCode();
    applyRoute({ workflow: RUN }, api);
    expect(api.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: RUN,
      })
    );
  });
});
