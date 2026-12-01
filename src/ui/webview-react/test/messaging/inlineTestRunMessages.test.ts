/**
 * The Test run's host messages through the real inbound router: the answer to
 * RUN_INLINE_TEST (launched, refused, needsConfirmation), the run list and the
 * wrapper-row badges.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@utils/logger", () => ({
  WebviewLog: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import { resetInlineProjectionHandlersForTests } from "@messaging/inlineProjectionMessageHandlers";
import { resetInlineTestRunNavigationForTests } from "@utils/inlineTestRunNavigation";
import { useUiStore } from "@store/uiStore";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  INLINE_TEST_RUN_CONFIRMATION_KINDS,
  INLINE_TEST_RUN_RESULT_STATUSES,
  USER_FEEDBACK_SEVERITY,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const BASE: WorkflowLineageViewAddress = {
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};
const ADDRESS: InlineAddress = {
  workflowKey: BASE.workflowKey,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
  base: BASE,
  inlinePath: ["step-1", "p2"],
};
const TEST_RUN = {
  workflowKey: "test-lineage" as never,
  runRef: "run-1" as never,
};

function dispatch(type: string, payload: Record<string, unknown> = {}) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type, ...payload } })
    );
  });
}

let postMessage: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  useUiStore.getState().resetUi();
  useInlineTestRunStore.getState().reset();
  resetInlineProjectionHandlersForTests();
  resetInlineTestRunNavigationForTests();
  useUiStore.setState({
    displayedViewAddress: ADDRESS,
    appliedViewAddress: ADDRESS,
    displayedDefinitionRevision: 7,
    inlineFrames: [
      {
        depth: 1,
        address: { ...ADDRESS, inlinePath: ["step-1"] },
        committed: true,
        label: "Build",
        summary: "",
      },
      {
        depth: 2,
        address: ADDRESS,
        committed: true,
        label: "Lint",
        summary: "",
      },
    ],
  });
  postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
  renderHook(() => useInboundMessageRouter());
});

afterEach(() => postMessage.mockRestore());

function launchFromStore(): void {
  useInlineTestRunStore
    .getState()
    .launch({ address: ADDRESS, expectedDefinitionRevision: 7 }, [
      "Build",
      "Lint",
    ]);
}

describe("INLINE_TEST_RUN_RESULT", () => {
  it("ignores a superseded request without settling the current launch", () => {
    launchFromStore();
    dispatch(MESSAGE_TYPES.INLINE_TEST_RUN_RESULT, {
      requestId: "stale",
      address: ADDRESS,
      status: INLINE_TEST_RUN_RESULT_STATUSES.LAUNCHED,
      testRun: TEST_RUN,
    });
    expect(useInlineTestRunStore.getState().launching).toBe(true);
    expect(useInlineTestRunStore.getState().opened).toBeNull();
  });

  it.each([
    INLINE_TEST_RUN_RESULT_STATUSES.LAUNCHED,
    INLINE_TEST_RUN_RESULT_STATUSES.NEEDS_CONFIRMATION,
  ])("settles but ignores %s after navigation", (status) => {
    launchFromStore();
    useUiStore.setState({ displayedViewAddress: BASE });
    dispatch(MESSAGE_TYPES.INLINE_TEST_RUN_RESULT, {
      requestId: useInlineTestRunStore.getState().pendingRequestId,
      address: ADDRESS,
      status,
      testRun: TEST_RUN,
      confirmation: INLINE_TEST_RUN_CONFIRMATION_KINDS.PARENT_OUTPUT_READS,
      message: "Confirm",
    });
    expect(useInlineTestRunStore.getState().launching).toBe(false);
    expect(useInlineTestRunStore.getState().opened).toBeNull();
    expect(useInlineTestRunStore.getState().confirmation).toBeNull();
  });

  it("launched: opens the run as a frame under the labels the test started from", () => {
    launchFromStore();
    postMessage.mockClear();

    dispatch(MESSAGE_TYPES.INLINE_TEST_RUN_RESULT, {
      requestId: useInlineTestRunStore.getState().pendingRequestId,
      address: ADDRESS,
      status: INLINE_TEST_RUN_RESULT_STATUSES.LAUNCHED,
      testRun: TEST_RUN,
    });

    const store = useInlineTestRunStore.getState();
    expect(store.launching).toBe(false);
    expect(store.opened).toMatchObject({
      ...TEST_RUN,
      base: BASE,
      inlinePath: ADDRESS.inlinePath,
      frameLabels: ["Build", "Lint"],
    });
    // The run loads like any other run, and the path's run list refreshes.
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: expect.objectContaining({
          workflowKey: TEST_RUN.workflowKey,
          runRef: TEST_RUN.runRef,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        }),
      })
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
        address: ADDRESS,
      })
    );
  });

  it("refused: shows the host's reason and opens nothing", () => {
    launchFromStore();
    dispatch(MESSAGE_TYPES.INLINE_TEST_RUN_RESULT, {
      requestId: useInlineTestRunStore.getState().pendingRequestId,
      address: ADDRESS,
      status: INLINE_TEST_RUN_RESULT_STATUSES.REFUSED,
      reason: "stale",
      error: "The parent changed since you last saw it.",
    });

    expect(useInlineTestRunStore.getState().launching).toBe(false);
    expect(useInlineTestRunStore.getState().opened).toBeNull();
    expect(useUiStore.getState().toastQueue).toMatchObject([
      {
        message: "The parent changed since you last saw it.",
        severity: USER_FEEDBACK_SEVERITY.ERROR,
      },
    ]);
  });

  it("needsConfirmation: keeps the question and the request it will re-send", () => {
    launchFromStore();
    dispatch(MESSAGE_TYPES.INLINE_TEST_RUN_RESULT, {
      requestId: useInlineTestRunStore.getState().pendingRequestId,
      address: ADDRESS,
      status: INLINE_TEST_RUN_RESULT_STATUSES.NEEDS_CONFIRMATION,
      confirmation: INLINE_TEST_RUN_CONFIRMATION_KINDS.PARENT_OUTPUT_READS,
      message: "Steps read $parent: output.",
      details: ["Step 2: $parent:output"],
    });

    const store = useInlineTestRunStore.getState();
    expect(store.launching).toBe(false);
    expect(store.confirmation).toMatchObject({
      kind: INLINE_TEST_RUN_CONFIRMATION_KINDS.PARENT_OUTPUT_READS,
      message: "Steps read $parent: output.",
      details: ["Step 2: $parent:output"],
      request: { address: ADDRESS, expectedDefinitionRevision: 7 },
      frameLabels: ["Build", "Lint"],
    });
    expect(store.opened).toBeNull();
  });
});

describe("INLINE_TEST_RUNS_LOADED", () => {
  it("isolates identical paths by base and rejects unsolicited replies", () => {
    const other = {
      ...ADDRESS,
      workflowKey: "other" as never,
      base: { ...BASE, workflowKey: "other" as never },
    };
    const store = useInlineTestRunStore.getState();
    store.requestRuns(ADDRESS);
    store.requestRuns(other);
    expect(Object.keys(useInlineTestRunStore.getState().runLists)).toHaveLength(
      2
    );
    store.resolveRuns({
      type: MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED,
      requestId: "unsolicited",
      address: { ...other, inlinePath: ["other"] },
      runs: [],
    });
    expect(Object.keys(useInlineTestRunStore.getState().runLists)).toHaveLength(
      2
    );
  });

  it("stores the list under its path, ignoring a superseded request", () => {
    useInlineTestRunStore.getState().requestRuns(ADDRESS);
    const requestId = (
      Object.values(useInlineTestRunStore.getState().runLists)[0] as {
        requestId: string;
      }
    ).requestId;

    dispatch(MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED, {
      requestId: "older",
      address: ADDRESS,
      runs: [],
    });
    expect(
      Object.values(useInlineTestRunStore.getState().runLists)[0].status
    ).toBe("loading");

    dispatch(MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED, {
      requestId,
      address: ADDRESS,
      workflowKey: TEST_RUN.workflowKey,
      runs: [],
    });
    expect(
      Object.values(useInlineTestRunStore.getState().runLists)[0]
    ).toMatchObject({ status: "loaded", workflowKey: TEST_RUN.workflowKey });
  });
});

describe("INLINE_TEST_RUN_BADGES", () => {
  it("replaces the badges for the address, and an empty list clears them", () => {
    const badge = {
      segment: "step-1",
      testRuns: [
        {
          ...TEST_RUN,
          inlinePath: ["step-1", "p2"],
          executionState: "running",
          crumbLabel: "Test run #1",
        },
      ],
    };
    dispatch(MESSAGE_TYPES.INLINE_TEST_RUN_BADGES, {
      address: BASE,
      badges: [badge],
    });
    expect(useInlineTestRunStore.getState()).toMatchObject({
      badgesAddress: BASE,
      badges: [badge],
    });

    dispatch(MESSAGE_TYPES.INLINE_TEST_RUN_BADGES, {
      address: BASE,
      badges: [],
    });
    expect(useInlineTestRunStore.getState().badges).toEqual([]);
  });
});
