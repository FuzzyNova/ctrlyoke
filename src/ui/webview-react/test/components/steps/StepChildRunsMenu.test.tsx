import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StepChildRunsMenu } from "@components/steps/StepChildRunsMenu";
import { createMessageHandlers } from "@/messaging/inboundMessageRouter";
import { useUiStore } from "@store/uiStore";
import {
  MESSAGE_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS as LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { StepChildRunEntry } from "@root/types/WebviewMessageTypes";

const postMessage = vi.fn();

const RUN_PARENT = { workflowKey: "wf", runRef: "run-2" } as never;
const SEGMENT = "abcdef012345";

function entry(overrides: Partial<StepChildRunEntry>): StepChildRunEntry {
  const attempt = overrides.attempt ?? 1;
  return {
    runRef: "run-2" as never,
    runId: 2,
    child: [{ segment: SEGMENT, attempt }],
    attempt,
    executionState: "completed",
    current: false,
    inThisRun: true,
    ...overrides,
  } as StepChildRunEntry;
}

const ENTRIES = [
  entry({ attempt: 2, current: true }),
  entry({ attempt: 1 }),
  entry({
    runRef: "run-1" as never,
    runId: 1,
    inThisRun: false,
    child: [{ segment: SEGMENT, attempt: 3 }],
    attempt: 3,
  }),
];

function open(parent: unknown = RUN_PARENT, thisRunCount?: number) {
  render(
    <StepChildRunsMenu
      menu={{ parent: parent as never, stepKey: "step-a", thisRunCount }}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: /^Runs/ }));
  const request = postMessage.mock.calls
    .map(([message]) => message)
    .find((message) => message.type === MESSAGE_TYPES.LIST_STEP_CHILD_RUNS);
  return request as { requestId: string; parent: unknown; stepKey: string };
}

function answer(request: { requestId: string }, entries = ENTRIES) {
  act(() => useUiStore.getState().setStepChildRuns(request.requestId, entries));
}

beforeEach(() => {
  postMessage.mockReset();
  useUiStore.getState().resetUi();
  Object.defineProperty(window, "vscodeApi", {
    configurable: true,
    value: { postMessage, getState: vi.fn(() => null), setState: vi.fn() },
  });
});

afterEach(() => cleanup());

describe("StepChildRunsMenu", () => {
  it("asks the host for the step's runs when opened, showing a loading line first", () => {
    const request = open();
    expect(request).toMatchObject({ parent: RUN_PARENT, stepKey: "step-a" });
    expect(screen.getByText(LABELS.runsLoading)).toBeInTheDocument();
  });

  it("splits the list into This run and Other runs, marking the current attempt", () => {
    answer(open());

    const thisRun = screen.getByRole("group", { name: LABELS.runsThisRun });
    const otherRuns = screen.getByRole("group", {
      name: LABELS.runsOtherRuns,
    });
    expect(thisRun).toHaveTextContent("Attempt 2");
    expect(thisRun).toHaveTextContent(LABELS.runsCurrent);
    expect(thisRun).toHaveTextContent("Attempt 1");
    expect(otherRuns).toHaveTextContent("Run 1 · Attempt 3");
    expect(otherRuns).not.toHaveTextContent("Attempt 2");
  });

  it("shows the count of this run's attempts on the button once the list is known", () => {
    answer(open(RUN_PARENT, undefined));
    expect(
      screen.getByRole("button", { name: /^Runs \(2\)/ })
    ).toBeInTheDocument();
  });

  it("labels a final step's passes", () => {
    answer(open(), [
      entry({
        pass: 2,
        attempt: 1,
        child: [{ segment: "final-2", attempt: 1 }],
      }),
    ]);
    expect(
      screen.getByText(/Final Step Pass 2 · Attempt 1/)
    ).toBeInTheDocument();
  });

  it("disables delete, but not open, in a read-only workflow", () => {
    useUiStore.setState({ viewedLineageIsSystemGenerated: true });
    answer(open());

    for (const button of screen.getAllByRole("menuitem", {
      name: new RegExp(`^${LABELS.runsDelete} `),
    })) {
      expect(button).toBeDisabled();
    }
    expect(screen.getByRole("menuitem", { name: /^Attempt 1/ })).toBeEnabled();
  });

  it("on a draft lists only other runs and omits the This run section", () => {
    answer(
      open({ workflowKey: "wf", kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT }),
      [ENTRIES[2]]
    );
    expect(
      screen.queryByRole("group", { name: LABELS.runsThisRun })
    ).toBeNull();
    expect(
      screen.getByRole("group", { name: LABELS.runsOtherRuns })
    ).toBeInTheDocument();
  });

  it("says a run has no attempts yet when only other runs have them", () => {
    answer(open(), [ENTRIES[2]]);
    expect(
      screen.getByRole("group", { name: LABELS.runsThisRun })
    ).toHaveTextContent(LABELS.runsEmptyThisRun);
  });

  it("sizes the popup to its rows, not to the narrow trigger, within the viewport", () => {
    answer(open());
    const popup = screen.getByRole("menu");
    expect(popup).toHaveClass("w-max");
    expect(popup.style.width).toBe("");
    expect(popup.style.minWidth).toBe("256px");
    expect(popup.style.maxWidth).toBe("480px");
  });

  it("opens the merged view at the chosen entry's child address and closes", () => {
    answer(open());
    fireEvent.click(screen.getByText("Run 1 · Attempt 3"));

    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
      child: {
        workflowKey: "wf",
        runRef: "run-1",
        child: [{ segment: SEGMENT, attempt: 3 }],
      },
    });
    expect(
      screen.queryByRole("group", { name: LABELS.runsThisRun })
    ).toBeNull();
    expect(useUiStore.getState().stepChildRuns).toBeNull();
  });

  it("asks for confirmation, says the delete is permanent, and sends nothing until confirmed", () => {
    answer(open());
    postMessage.mockClear();
    fireEvent.click(
      screen.getByRole("menuitem", { name: `${LABELS.runsDelete} Attempt 1` })
    );

    expect(screen.getByText(LABELS.runsDeleteDialogTitle)).toBeInTheDocument();
    expect(screen.getByText(/permanently deletes/)).toBeInTheDocument();
    expect(postMessage).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: LABELS.runsDeleteCancel })
    );
    expect(postMessage).not.toHaveBeenCalled();
    expect(screen.queryByText(LABELS.runsDeleteDialogTitle)).toBeNull();

    fireEvent.click(
      screen.getByRole("menuitem", { name: `${LABELS.runsDelete} Attempt 1` })
    );
    fireEvent.click(
      screen.getByRole("button", { name: LABELS.runsDeleteConfirm })
    );
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.DELETE_CHILD_RUN,
      requestId: expect.any(String),
      run: {
        workflowKey: "wf",
        runRef: "run-2",
        child: [{ segment: SEGMENT, attempt: 1 }],
      },
    });
  });

  it("drops an attempt from the list when the host confirms its deletion", () => {
    answer(open());
    act(() =>
      createMessageHandlers(false)[MESSAGE_TYPES.CHILD_RUN_DELETED]({
        type: MESSAGE_TYPES.CHILD_RUN_DELETED,
        requestId: "r",
        run: {
          workflowKey: "wf",
          runRef: "run-2",
          child: [{ segment: SEGMENT, attempt: 1 }],
        },
      } as never)
    );
    const thisRun = screen.getByRole("group", { name: LABELS.runsThisRun });
    expect(thisRun).not.toHaveTextContent("Attempt 1");
    expect(thisRun).toHaveTextContent("Attempt 2");
    // The same attempt number in another run is a different attempt.
    expect(
      screen.getByRole("group", { name: LABELS.runsOtherRuns })
    ).toHaveTextContent("Run 1 · Attempt 3");
  });

  it("applies the host's list through the inbound handler, ignoring a stale answer", () => {
    const request = open();
    const handler = createMessageHandlers(false)[MESSAGE_TYPES.STEP_CHILD_RUNS];
    act(() =>
      handler({
        type: MESSAGE_TYPES.STEP_CHILD_RUNS,
        requestId: "someone-else",
        stepKey: "step-a",
        entries: ENTRIES,
      } as never)
    );
    expect(screen.getByText(LABELS.runsLoading)).toBeInTheDocument();
    act(() =>
      handler({
        type: MESSAGE_TYPES.STEP_CHILD_RUNS,
        requestId: request.requestId,
        stepKey: "step-a",
        entries: [],
      } as never)
    );
    expect(screen.getByText(LABELS.runsEmpty)).toBeInTheDocument();
  });

  it("cannot delete an attempt that is still running", () => {
    answer(open(), [entry({ attempt: 1, executionState: "running" })]);
    expect(
      screen.getByRole("menuitem", { name: `${LABELS.runsDelete} Attempt 1` })
    ).toBeDisabled();
  });
  it("does not clear another menu's request when unmounted", () => {
    const first = render(
      <StepChildRunsMenu menu={{ parent: RUN_PARENT, stepKey: "first" }} />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Runs/ }));
    const second = render(
      <StepChildRunsMenu menu={{ parent: RUN_PARENT, stepKey: "second" }} />
    );
    fireEvent.click(second.container.querySelector("button")!);
    const request = useUiStore.getState().stepChildRuns;
    first.unmount();
    expect(useUiStore.getState().stepChildRuns).toEqual(request);
  });

  it("shows another menu's list count only on that menu's button", () => {
    const first = render(
      <StepChildRunsMenu
        menu={{ parent: RUN_PARENT, stepKey: "first", thisRunCount: 1 }}
      />
    );
    const second = render(
      <StepChildRunsMenu menu={{ parent: RUN_PARENT, stepKey: "second" }} />
    );
    fireEvent.click(second.container.querySelector("button")!);
    const request = postMessage.mock.calls
      .map(([message]) => message)
      .find((message) => message.type === MESSAGE_TYPES.LIST_STEP_CHILD_RUNS);
    answer(request);
    expect(second.container.querySelector("button")).toHaveTextContent(
      "Runs (2)"
    );
    expect(first.container.querySelector("button")).toHaveTextContent(
      "Runs (1)"
    );
  });

  it("closes an open menu when its parent changes", () => {
    const view = render(
      <StepChildRunsMenu menu={{ parent: RUN_PARENT, stepKey: "step" }} />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Runs/ }));
    view.rerender(
      <StepChildRunsMenu
        menu={{
          parent: { workflowKey: "wf", runRef: "run-3" } as never,
          stepKey: "step",
        }}
      />
    );
    expect(screen.getByRole("button", { name: /^Runs/ })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    expect(useUiStore.getState().stepChildRuns).toBeNull();
  });
});

describe("StepChildRunsMenu keyboard", () => {
  it("moves focus into the list when opened from the keyboard and walks it with the arrow keys", () => {
    render(
      <StepChildRunsMenu menu={{ parent: RUN_PARENT, stepKey: "step-a" }} />
    );
    const trigger = screen.getByRole("button", { name: /^Runs/ });
    // A keyboard-activated click carries detail 0.
    fireEvent.click(trigger, { detail: 0 });
    const request = postMessage.mock.calls
      .map(([message]) => message)
      .find((message) => message.type === MESSAGE_TYPES.LIST_STEP_CHILD_RUNS);
    answer(request);

    const items = screen.getAllByRole("menuitem");
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0], { key: "ArrowDown" });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(items[1], { key: "End" });
    expect(items[items.length - 1]).toHaveFocus();
    fireEvent.keyDown(items[items.length - 1], { key: "ArrowDown" });
    expect(items[0]).toHaveFocus();

    fireEvent.keyDown(items[0], { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("leaves focus on the button when opened with the pointer", () => {
    render(
      <StepChildRunsMenu menu={{ parent: RUN_PARENT, stepKey: "step-a" }} />
    );
    const trigger = screen.getByRole("button", { name: /^Runs/ });
    trigger.focus();
    fireEvent.click(trigger, { detail: 1 });
    const request = postMessage.mock.calls
      .map(([message]) => message)
      .find((message) => message.type === MESSAGE_TYPES.LIST_STEP_CHILD_RUNS);
    answer(request);
    expect(trigger).toHaveFocus();
  });

  it("skips a running attempt's disabled Delete", () => {
    render(
      <StepChildRunsMenu menu={{ parent: RUN_PARENT, stepKey: "step-a" }} />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Runs/ }), {
      detail: 0,
    });
    const request = postMessage.mock.calls
      .map(([message]) => message)
      .find((message) => message.type === MESSAGE_TYPES.LIST_STEP_CHILD_RUNS);
    answer(request, [entry({ attempt: 1, executionState: "running" })]);

    const [openItem, deleteItem] = screen.getAllByRole("menuitem");
    expect(deleteItem).toBeDisabled();
    fireEvent.keyDown(openItem, { key: "ArrowDown" });
    expect(openItem).toHaveFocus();
  });
});
