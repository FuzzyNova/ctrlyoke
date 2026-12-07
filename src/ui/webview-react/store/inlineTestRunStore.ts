import { create } from "zustand";
import {
  INLINE_TEST_RUN_CONFIRMATION_KINDS,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineTestRunConfirmationKind,
} from "@root/types/DashboardConstants";
import type {
  InlinePath,
  RunRef,
  WorkflowKey,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type {
  InlineTestRunBadge,
  InlineTestRunEntry,
  InlineTestRunsLoadedMessage,
  RunInlineTestMessage,
} from "@root/types/WebviewMessageTypes";
import { workflowViewAddressKey } from "@utils/viewAddress";
import { sendMessage } from "@messaging/sendMessage";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

let requestSequence = 0;

function nextRequestId(prefix: string): string {
  requestSequence += 1;
  return `${prefix}-${Date.now()}-${requestSequence}`;
}

/** A Test run the client opened as a frame: where it came from and how to get back. */
export interface OpenedTestRun {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /** The parent the test belongs to; Back returns here. */
  base: WorkflowLineageViewAddress;
  /** The path of the inline workflow the run tests, from `base`. */
  inlinePath: InlinePath;
  /** Breadcrumb labels for the frames between the parent and the run; shorter than `inlinePath` when unknown. */
  frameLabels: string[];
  /** "Test run #N", when the host already named it. */
  crumbLabel?: string;
}

/** A question the host asked before launching, kept until the user answers. */
export interface PendingTestRunConfirmation {
  kind: InlineTestRunConfirmationKind;
  message: string;
  details: string[];
  /** The request to re-send, with the acknowledgements given so far. */
  request: Pick<
    RunInlineTestMessage,
    | "address"
    | "expectedDefinitionRevision"
    | "confirmWorkspaceCheckout"
    | "acknowledgeParentOutputReads"
  >;
  /** Breadcrumb context captured when the test was requested. */
  frameLabels: string[];
}

/** Where a path's Test run list is: asked for, or answered. */
export const INLINE_TEST_RUN_LIST_STATUSES = {
  LOADING: "loading",
  LOADED: "loaded",
} as const;

export type InlineTestRunList =
  | {
      status: typeof INLINE_TEST_RUN_LIST_STATUSES.LOADING;
      requestId: string;
    }
  | {
      status: typeof INLINE_TEST_RUN_LIST_STATUSES.LOADED;
      requestId: string;
      workflowKey?: WorkflowKey;
      runs: InlineTestRunEntry[];
    };

interface InlineTestRunState {
  /** The address the badges were computed for. */
  badgesAddress: WorkflowViewAddress | null;
  badges: InlineTestRunBadge[];
  /** Test run lists keyed by the full projection address. */
  runLists: Record<string, InlineTestRunList>;
  /** A launch is waiting for the host's answer. */
  launching: boolean;
  pendingRequestId: string | null;
  /** The frame labels of the launch in flight, for opening the run afterwards. */
  launchFrameLabels: string[];
  /** The view the launch in flight was pressed on; its answer applies only while it is still on screen. */
  launchOriginKey: string | null;
  /** The request last sent, so a `needsConfirmation` answer can re-send it. */
  lastRequest: PendingTestRunConfirmation["request"] | null;
  confirmation: PendingTestRunConfirmation | null;
  opened: OpenedTestRun | null;

  setBadges: (
    address: WorkflowViewAddress,
    badges: InlineTestRunBadge[]
  ) => void;
  /** Ask the host for the Test runs of one inline path. */
  requestRuns: (address: InlineAddress) => void;
  resolveRuns: (message: InlineTestRunsLoadedMessage) => void;
  /**
   * Remove deleted runs of the Test run lineage `workflowKey` from every
   * loaded list at once: `runRef`, or all of them when it is omitted. The
   * host's delete broadcasts nothing for a lineage the client does not view,
   * so a list would otherwise keep them until asked again. A no-op for any
   * other lineage.
   */
  dropRuns: (workflowKey: WorkflowKey, runRef?: RunRef) => void;
  /** Send `RUN_INLINE_TEST`; `frameLabels` are the breadcrumb labels to show once the run opens. */
  launch: (
    request: PendingTestRunConfirmation["request"],
    frameLabels: string[]
  ) => void;
  settleLaunch: () => void;
  setConfirmation: (confirmation: PendingTestRunConfirmation | null) => void;
  /** The user agreed to the pending question: re-send with its acknowledgement set. */
  confirmPending: () => void;
  setOpened: (opened: OpenedTestRun | null) => void;
  reset: () => void;
}

const INITIAL: Pick<
  InlineTestRunState,
  | "badgesAddress"
  | "badges"
  | "runLists"
  | "launching"
  | "pendingRequestId"
  | "launchFrameLabels"
  | "launchOriginKey"
  | "lastRequest"
  | "confirmation"
  | "opened"
> = {
  badgesAddress: null,
  badges: [],
  runLists: {},
  launching: false,
  pendingRequestId: null,
  launchFrameLabels: [],
  launchOriginKey: null,
  lastRequest: null,
  confirmation: null,
  opened: null,
};

export const useInlineTestRunStore = create<InlineTestRunState>((set, get) => ({
  ...INITIAL,

  setBadges: (address, badges) => set({ badgesAddress: address, badges }),

  requestRuns: (address) => {
    const key = workflowViewAddressKey(address);
    const requestId = nextRequestId("inline-test-runs");
    set((state) => ({
      runLists: {
        ...state.runLists,
        [key]: { status: INLINE_TEST_RUN_LIST_STATUSES.LOADING, requestId },
      },
    }));
    sendMessage(MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS, { requestId, address });
  },

  resolveRuns: (message) => {
    const key = workflowViewAddressKey(message.address);
    const current = get().runLists[key];
    // A reply to a superseded request is stale.
    if (
      !current ||
      current.status !== INLINE_TEST_RUN_LIST_STATUSES.LOADING ||
      current.requestId !== message.requestId
    )
      return;
    set((state) => ({
      runLists: {
        ...state.runLists,
        [key]: {
          status: INLINE_TEST_RUN_LIST_STATUSES.LOADED,
          requestId: message.requestId,
          workflowKey: message.workflowKey,
          runs: message.runs,
        },
      },
    }));
  },

  dropRuns: (workflowKey, runRef) =>
    set((state) => {
      let changed = false;
      const runLists: Record<string, InlineTestRunList> = {};
      for (const [key, list] of Object.entries(state.runLists)) {
        if (
          list.status !== INLINE_TEST_RUN_LIST_STATUSES.LOADED ||
          list.workflowKey !== workflowKey
        ) {
          runLists[key] = list;
          continue;
        }
        const runs =
          runRef === undefined
            ? []
            : list.runs.filter((run) => run.summary.runRef !== runRef);
        changed ||= runs.length !== list.runs.length;
        runLists[key] = { ...list, runs };
      }
      return changed ? { runLists } : state;
    }),

  launch: (request, frameLabels) => {
    const requestId = nextRequestId("inline-test-run");
    set({
      launching: true,
      pendingRequestId: requestId,
      launchFrameLabels: frameLabels,
      launchOriginKey: workflowViewAddressKey(request.address),
      lastRequest: request,
      confirmation: null,
    });
    sendMessage(MESSAGE_TYPES.RUN_INLINE_TEST, {
      requestId,
      ...request,
    });
  },

  settleLaunch: () => set({ launching: false, pendingRequestId: null }),

  setConfirmation: (confirmation) => set({ confirmation }),

  confirmPending: () => {
    const pending = get().confirmation;
    if (!pending) return;
    const request = {
      ...pending.request,
      ...(pending.kind === INLINE_TEST_RUN_CONFIRMATION_KINDS.WORKSPACE_CHECKOUT
        ? { confirmWorkspaceCheckout: true }
        : { acknowledgeParentOutputReads: true }),
    };
    get().launch(request, pending.frameLabels);
  },

  setOpened: (opened) => set({ opened }),

  reset: () => set({ ...INITIAL }),
}));

/** The lineage address of the run a Test run opens. */
export function testRunViewAddress(run: {
  workflowKey: WorkflowKey;
  runRef: RunRef;
}): WorkflowViewAddress {
  return {
    workflowKey: run.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: run.runRef,
  };
}
