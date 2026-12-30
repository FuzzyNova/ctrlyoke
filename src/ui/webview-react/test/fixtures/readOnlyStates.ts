/**
 * The read-only states of the step list (step panel plan, Part 3), and a fake
 * output navigation controller, shared by the panel and chip rail tests.
 */
import { vi } from "vitest";
import { useUiStore } from "@store/uiStore";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  RUNNER_IDS,
  type InlineFrameMode,
} from "@root/types/DashboardConstants";
import {
  setActiveOutputNavigationController,
  type OutputNavigationController,
} from "@utils/outputNavigation";
import { inlineViewAddress, runViewAddress } from "./viewAddresses";

const BASE = runViewAddress("wf", "run-root");

export function openInlineFrame(mode: InlineFrameMode): void {
  const address = inlineViewAddress(BASE, ["step-a"], [{ attempt: 1 }]);
  useUiStore.setState({
    displayedViewAddress: address,
    appliedViewAddress: address,
    inlineProjectionBase: BASE,
    inlineFrames: [
      {
        depth: 1,
        address,
        committed: true,
        label: "Verify",
        summary: "Inline workflow",
        mode,
        selection: { attempt: 1 },
        attempts: [1],
      },
    ],
    inlineProjectionReadOnly: {
      reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
      message:
        INLINE_PROJECTION_READ_ONLY_MESSAGES[
          INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
        ],
    },
  });
}

function makeExternallyManaged(): void {
  useUiStore.setState({
    activeWorkflowId: "wf",
    loadedWorkflows: [
      {
        id: "wf",
        externalOwner: { locality: "external", runner: RUNNER_IDS.CLI },
      },
    ] as never,
  });
}

interface ReadOnlyState {
  name: string;
  apply: () => void;
  /** Whether a click may still select a step for the editor. */
  selectable: boolean;
}

export const READ_ONLY_STATES: readonly ReadOnlyState[] = [
  {
    name: "an externally managed run",
    apply: makeExternallyManaged,
    selectable: false,
  },
  {
    name: "a system-generated workflow",
    apply: () => useUiStore.setState({ viewedLineageIsSystemGenerated: true }),
    selectable: false,
  },
  {
    name: "a deleted workflow",
    apply: () =>
      useUiStore.setState({
        displayedViewAddress: BASE,
        viewingDeletedWorkflow: { workflowKey: BASE.workflowKey } as never,
      }),
    selectable: false,
  },
  {
    name: "a started inline definition",
    apply: () => openInlineFrame(INLINE_FRAME_MODES.DEFINITION),
    selectable: false,
  },
  {
    name: "a read-only child run",
    apply: () => openInlineFrame(INLINE_FRAME_MODES.RUN),
    selectable: true,
  },
];

/**
 * Installs a controller that has output for every target, and runs frames now.
 * Call `restore` when the test ends.
 */
export function stubOutputNavigation() {
  const scrollToTarget = vi.fn<OutputNavigationController["scrollToTarget"]>();
  const scrollToAttempt =
    vi.fn<OutputNavigationController["scrollToAttempt"]>();
  setActiveOutputNavigationController({
    scrollToRowIndex: vi.fn(),
    scrollToTarget,
    scrollToAttempt,
    getTargetScrollFraction: () => 0.25,
    isNavigationPending: () => false,
  });
  // A spy, not `vi.unstubAllGlobals`, which would drop the setup file's stubs.
  const frames = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((callback) => {
      callback(0);
      return 1;
    });
  return {
    scrollToTarget,
    scrollToAttempt,
    restore: () => {
      frames.mockRestore();
      setActiveOutputNavigationController(null);
    },
  };
}
