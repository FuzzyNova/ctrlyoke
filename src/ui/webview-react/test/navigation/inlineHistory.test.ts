import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useNavigationSync } from "@/navigation/useNavigationSync";
import { useNavHistory } from "@/navigation/useNavHistory";
import { useRouteHistoryStore } from "@/navigation/routeHistoryStore";
import {
  applyRoute,
  isAwaitingRoute,
  resetAwaitedRouteForTests,
} from "@/navigation/applyRoute";
import { MESSAGE_TYPES } from "@/types/messages";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useUiStore } from "@store/uiStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";

const PARENT = { workflowKey: "parent" as never, kind: "draft" as const };
const OTHER = { workflowKey: "other" as never, kind: "draft" as const };
const AT = (...inlinePath: string[]): WorkflowViewAddress => ({
  workflowKey: "parent" as never,
  kind: "inline" as const,
  base: PARENT,
  inlinePath,
});

/** What the host's replies do to the client's address. */
function show(address: WorkflowViewAddress | null): void {
  act(() => {
    useUiStore.setState({
      displayedViewAddress: address,
      appliedViewAddress: address,
      pendingRunViewRequestId: null,
    });
  });
}

let postMessage: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  useWorkspaceViewerStore.getState().reset();
  useUiStore.getState().resetUi();
  useRouteHistoryStore.getState().reset();
  resetAwaitedRouteForTests();
  postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
});

afterEach(() => {
  postMessage.mockRestore();
});

function mount() {
  renderHook(() => useNavigationSync());
  return renderHook(() => useNavHistory());
}

describe("Back/Forward through inline workflows (VS Code webview)", () => {
  it("Forward reopens the child after Back closed it", () => {
    show(PARENT);
    const nav = mount();
    show(AT("step-1"));

    act(() => nav.result.current.back());
    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: 0,
    });
    show(PARENT);
    expect(nav.result.current.canForward).toBe(true);

    act(() => nav.result.current.forward());
    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
      address: AT("step-1"),
    });
    show(AT("step-1"));
    expect(nav.result.current.canBack).toBe(true);
    expect(nav.result.current.canForward).toBe(false);
  });

  it("Back from another workflow returns to the child, and Forward still leads back", () => {
    show(PARENT);
    const nav = mount();
    show(AT("step-1", "p2"));
    show(OTHER);

    act(() => nav.result.current.back());
    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
      address: AT("step-1", "p2"),
    });
    // The host passes through the base and the first level on its way.
    show(null);
    show(PARENT);
    show(AT("step-1"));
    show(AT("step-1", "p2"));

    const history = useRouteHistoryStore.getState();
    expect(history.past).toHaveLength(1);
    expect(history.current?.inline).toBe("step-1/p2");
    expect(history.future).toHaveLength(1);
    expect(nav.result.current.canForward).toBe(true);
  });

  it("a navigation elsewhere while a chain reopens is recorded", () => {
    show(PARENT);
    const nav = mount();
    show(AT("step-1"));
    show(OTHER);

    act(() => nav.result.current.back());
    show(PARENT);
    // The step was gone: the user picks a third workflow from the base.
    const third = { workflowKey: "third" as never, kind: "draft" as const };
    show(third);

    const history = useRouteHistoryStore.getState();
    expect(history.current?.workflow).toEqual(third);
    expect(history.future).toHaveLength(0);
  });
});

describe("isAwaitingRoute", () => {
  it("is false when no history step is being carried out", () => {
    expect(isAwaitingRoute({ workflow: PARENT })).toBe(false);
  });

  it("holds on the way to the target and ends when it is reached", () => {
    useUiStore.setState({ displayedViewAddress: OTHER });
    applyRoute({ workflow: PARENT, inline: "a/b" }, { postMessage: vi.fn() });
    expect(isAwaitingRoute({ workflow: OTHER })).toBe(true);
    expect(isAwaitingRoute({ workflow: PARENT })).toBe(true);
    expect(isAwaitingRoute({ workflow: PARENT, inline: "a" })).toBe(true);
    expect(isAwaitingRoute({ workflow: PARENT, inline: "a/b" })).toBe(false);
    expect(isAwaitingRoute({ workflow: PARENT, inline: "a" })).toBe(false);
  });

  it("ends on a view off the way", () => {
    useUiStore.setState({ displayedViewAddress: PARENT });
    applyRoute({ workflow: PARENT, inline: "a" }, { postMessage: vi.fn() });
    expect(isAwaitingRoute({ workflow: PARENT, inline: "x" })).toBe(false);
    expect(isAwaitingRoute({ workflow: PARENT })).toBe(false);
  });
});
