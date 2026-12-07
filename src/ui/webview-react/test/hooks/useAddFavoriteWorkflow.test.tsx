import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAddFavoriteWorkflow } from "@hooks/useAddFavoriteWorkflow";
import { useEditorStore } from "@store/editorStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore, type RecentWorkflow } from "@store/uiStore";
import { useInlineCopyStore } from "@store/inlineCopyStore";
import { FINAL_STEP_PHASES, MESSAGE_TYPES, STEP_TYPES } from "@/types/messages";
import {
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  INSERT_STEP_SOURCES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { resolveFavoriteWorkflowReference } from "@utils/favoriteWorkflowReference";
import type { WorkflowKey } from "@root/types/CtrlYokeTypes";

const postMessage = vi.fn();
let hook: ReturnType<typeof useAddFavoriteWorkflow>;

function Probe() {
  hook = useAddFavoriteWorkflow();
  return <div>{hook.favoriteModal}</div>;
}

const address = (key: string) => ({
  workflowKey: key as WorkflowKey,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
});
const row = (
  key: string,
  extra: Partial<RecentWorkflow> = {}
): RecentWorkflow => ({
  address: address(key) as RecentWorkflow["address"],
  workflowName: key.toUpperCase(),
  executionState: "idle",
  ...extra,
});

const sent = (type: string) =>
  postMessage.mock.calls.map((c) => c[0]).filter((m) => m.type === type);

describe("useAddFavoriteWorkflow", () => {
  beforeEach(() => {
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(() => null), setState: vi.fn() },
    });
    useWorkflowStore.getState().resetWorkflow();
    useEditorStore.getState().resetEditor();
    useUiStore.getState().resetUi();
    useInlineCopyStore.getState().dismiss();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "t.prompt.md",
      steps: [{ prompt: "one" }, { prompt: "two" }],
    });
    useUiStore.setState({
      displayedViewAddress: address("target") as never,
      recentWorkflowsLoaded: true,
      recentWorkflows: [
        row("target", { isFavorite: true }),
        row("with-file", {
          isFavorite: true,
          originalFile: "/repo/flows/a.ctrlyoke.yaml",
        }),
        row("draft-only", { isFavorite: true }),
        row("plain"),
      ],
    });
  });
  afterEach(() => cleanup());

  it("offers the favorites except the insert target and non-favorites", () => {
    render(<Probe />);
    expect(hook.favorites).toEqual([
      {
        workflowKey: "with-file",
        name: "WITH-FILE",
        originalFile: "/repo/flows/a.ctrlyoke.yaml",
      },
      { workflowKey: "draft-only", name: "DRAFT-ONLY" },
    ]);
  });

  it("offers none when every favorite is the target itself", () => {
    useUiStore.setState({
      recentWorkflows: [row("target", { isFavorite: true })],
    });
    render(<Probe />);
    expect(hook.favorites).toEqual([]);
  });

  it("asks for the recent list when it has not loaded", () => {
    useUiStore.setState({ recentWorkflowsLoaded: false });
    render(<Probe />);
    expect(sent(MESSAGE_TYPES.GET_RECENT_WORKFLOWS)).toHaveLength(1);
  });

  it("a file favorite asks the host for the reference, then inserts a file step and selects it", async () => {
    render(<Probe />);
    let done!: Promise<void>;
    act(() => {
      done = hook.addFavorite(hook.favorites[0], 1);
    });
    const [request] = sent(MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE);
    expect(request.filePath).toBe("/repo/flows/a.ctrlyoke.yaml");
    expect(sent(MESSAGE_TYPES.INSERT_WORKFLOW_STEP)).toHaveLength(0);

    await act(async () => {
      resolveFavoriteWorkflowReference(
        request.targetKey,
        "flows/a.ctrlyoke.yaml"
      );
      await done;
    });
    expect(sent(MESSAGE_TYPES.INSERT_WORKFLOW_STEP)).toEqual([
      {
        type: MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
        afterIndex: 1,
        step: { type: STEP_TYPES.WORKFLOW, workflow: "flows/a.ctrlyoke.yaml" },
        source: INSERT_STEP_SOURCES.FAVORITE,
      },
    ]);

    act(() =>
      useWorkflowStore.getState().loadWorkflow({
        fileName: "t.prompt.md",
        steps: [
          { prompt: "one" },
          { prompt: "two" },
          { type: STEP_TYPES.WORKFLOW, workflow: "flows/a.ctrlyoke.yaml" },
        ],
      })
    );
    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 2,
    });
  });

  it("a refused reference inserts nothing", async () => {
    vi.useFakeTimers();
    try {
      render(<Probe />);
      let done!: Promise<void>;
      act(() => {
        done = hook.addFavorite(hook.favorites[0], 0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_001);
        await done;
      });
      expect(sent(MESSAGE_TYPES.INSERT_WORKFLOW_STEP)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a draft-only favorite goes through the inline copy request, and the confirmed copy is inserted at the menu's position", () => {
    render(<Probe />);
    act(() => void hook.addFavorite(hook.favorites[1], 0));

    const [copy] = sent(MESSAGE_TYPES.COPY_INLINE_DEFINITION);
    expect(copy.source).toEqual({
      kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
      workflowKey: "draft-only",
    });
    expect(sent(MESSAGE_TYPES.INSERT_WORKFLOW_STEP)).toHaveLength(0);
    expect(sent(MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW)).toHaveLength(0);

    const definition = { steps: [{ prompt: "copied" }] };
    act(() =>
      useInlineCopyStore.getState().resolve({
        type: MESSAGE_TYPES.INLINE_DEFINITION_COPIED,
        requestId: copy.requestId,
        address: copy.address,
        ok: true,
        definition,
        report: {
          source: { kind: "file", path: "x" },
          droppedFileKeys: [],
          droppedDefaultedKeys: [],
          defaultedKeysInferred: false,
          excludedCliVars: [],
          unresolvableReferences: [],
          droppedTrustedExternalRoots: [],
        },
      } as never)
    );
    // The confirmation modal is the existing one, owned by this hook.
    act(() => {
      fireEvent.click(document.getElementById("inline-copy-confirm")!);
    });

    expect(sent(MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW)).toHaveLength(0);
    expect(sent(MESSAGE_TYPES.INSERT_WORKFLOW_STEP)).toEqual([
      {
        type: MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
        afterIndex: 0,
        step: {
          type: STEP_TYPES.WORKFLOW,
          name: "DRAFT-ONLY",
          workflow: definition,
        },
        source: INSERT_STEP_SOURCES.FAVORITE,
      },
    ]);
  });

  it("drops a pending copy when another workflow comes on screen", () => {
    render(<Probe />);
    act(() => void hook.addFavorite(hook.favorites[1], 0));
    expect(useInlineCopyStore.getState().pending).not.toBeNull();
    act(() =>
      useUiStore.setState({ displayedViewAddress: address("other") as never })
    );
    expect(useInlineCopyStore.getState().pending).toBeNull();
  });
});
