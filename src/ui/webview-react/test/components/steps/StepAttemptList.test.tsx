import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Profiler } from "react";
import {
  StepAttemptList,
  type StepAttemptListProps,
  type StepAttemptListRow,
} from "@components/steps/StepAttemptList";
import { useUiStore } from "@store/uiStore";
import { COLLAPSE_ANIMATION_DURATION_MS } from "@utils/panelAnimation";
import {
  STEP_ATTEMPT_RETRIED_STATUS,
  STEP_STATUS,
} from "@root/types/DashboardConstants";
import { stubElementLayoutForFile } from "../../fixtures/elementLayout";

stubElementLayoutForFile({ height: () => 22, width: () => 200 });

const row = (
  attempt: number,
  extra: Partial<StepAttemptListRow> = {}
): StepAttemptListRow => ({
  key: String(attempt),
  label: `Row ${attempt}`,
  status: STEP_ATTEMPT_RETRIED_STATUS,
  ...extra,
});

function listProps(
  overrides: Partial<StepAttemptListProps> = {}
): StepAttemptListProps {
  return {
    listKey: "list",
    itemName: "step 1",
    listLabel: "attempts of step 1",
    header: {
      label: "Row 1",
      status: STEP_STATUS.COMPLETED,
      countLabel: "2 attempts",
    },
    rows: [
      row(0, { durationSeconds: 31, tokenLabel: "9.8k" }),
      row(1, { status: STEP_STATUS.COMPLETED }),
    ],
    onSelectHeader: vi.fn(),
    onSelectRow: vi.fn(),
    ...overrides,
  };
}

const chevron = () =>
  screen.getByRole("button", { name: /(Show|Hide) attempts of step 1/ });
const header = () =>
  screen.getByRole("button", { name: /scroll output of step 1/ });

describe("StepAttemptList", () => {
  beforeEach(() => {
    useUiStore.setState({ expandedAttemptListKeys: new Set() });
  });

  it("starts closed and summarizes the latest row", () => {
    render(<StepAttemptList {...listProps()} />);

    expect(chevron()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list")).toBeNull();
    expect(header()).toHaveTextContent("Row 1·2 attempts");
    expect(header()).toHaveAccessibleName(
      "Row 1, completed, 2 attempts, scroll output of step 1"
    );
  });

  it("toggles from the chevron and navigates from the label", () => {
    const props = listProps();
    render(<StepAttemptList {...props} />);

    fireEvent.click(header());
    expect(props.onSelectHeader).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("list")).toBeNull();

    fireEvent.click(chevron());
    expect(chevron()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(props.onSelectHeader).toHaveBeenCalledTimes(1);

    fireEvent.click(chevron());
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("keeps the rows mounted until the closing motion ends", () => {
    vi.useFakeTimers();
    const { container } = render(<StepAttemptList {...listProps()} />);
    const region = () => container.querySelector(".cy-collapsible");
    const mountedRows = () =>
      container.querySelectorAll('[role="listitem"]').length;
    expect(region()).toHaveAttribute("data-collapsed", "true");
    expect(mountedRows()).toBe(0);

    fireEvent.click(chevron());
    expect(region()).toHaveAttribute("data-collapsed", "false");
    expect(mountedRows()).toBe(2);

    fireEvent.click(chevron());
    expect(region()).toHaveAttribute("data-collapsed", "true");
    act(() => vi.advanceTimersByTime(COLLAPSE_ANIMATION_DURATION_MS));
    expect(mountedRows()).toBe(2);
    act(() => vi.advanceTimersByTime(100));
    expect(mountedRows()).toBe(0);
    vi.useRealTimers();
  });

  it("shows each row's details and reports the row clicked", () => {
    const props = listProps();
    render(<StepAttemptList {...props} />);
    fireEvent.click(chevron());

    const [first, second] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent("Row 00:31.09.8k");
    expect(within(first).getByRole("img")).toHaveAttribute("title", "Retried");
    expect(
      within(second).getByRole("img", { name: STEP_STATUS.COMPLETED })
    ).toBeInTheDocument();

    fireEvent.click(within(second).getByRole("button"));
    expect(props.onSelectRow).toHaveBeenCalledWith("1");
  });

  it("times a running latest row in the header", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    render(
      <StepAttemptList
        {...listProps({
          header: {
            label: "Retry 3 of 5",
            status: STEP_STATUS.RUNNING,
            tickingSince: 58_000,
          },
        })}
      />
    );

    expect(header()).toHaveTextContent("Retry 3 of 5·0:42");
    act(() => vi.advanceTimersByTime(1000));
    expect(header()).toHaveTextContent("0:43");
    vi.useRealTimers();
  });

  it("scrolls new rows into view until the user scrolls up", () => {
    const rows = [0, 1].map((attempt) => row(attempt));
    const { rerender } = render(<StepAttemptList {...listProps({ rows })} />);
    fireEvent.click(chevron());
    const list = screen.getByRole("list");
    let scrollHeight = 200;
    Object.defineProperty(list, "scrollHeight", { get: () => scrollHeight });
    const grow = (count: number) => {
      scrollHeight += 22;
      rerender(
        <StepAttemptList
          {...listProps({
            rows: Array.from({ length: count }, (_, i) => row(i)),
          })}
        />
      );
    };

    grow(3);
    expect(list.scrollTop).toBe(222);

    list.scrollTop = 10;
    fireEvent.scroll(list);
    grow(4);
    expect(list.scrollTop).toBe(10);
  });

  it.each([
    [50, false],
    [51, true],
  ])("with %i rows, windows the list: %s", (count, windowed) => {
    render(
      <StepAttemptList
        {...listProps({
          rows: Array.from({ length: count }, (_, i) => row(i)),
        })}
      />
    );
    fireEvent.click(chevron());

    const mounted = screen.getAllByRole("listitem").length;
    expect(mounted < count).toBe(windowed);
    expect(mounted).toBeGreaterThan(0);
  });

  it("indents a row under another and names what it belongs to", () => {
    render(
      <StepAttemptList
        {...listProps({
          rows: [row(0), row(1, { isIndented: true, context: "Row 0" })],
        })}
      />
    );
    fireEvent.click(chevron());

    const [parent, child] = screen.getAllByRole("listitem");
    expect(parent.querySelector("[aria-hidden].w-\\[26px\\]")).toBeNull();
    expect(child.querySelector("[aria-hidden].w-\\[26px\\]")).not.toBeNull();
    expect(within(child).getByRole("button")).toHaveAccessibleName(
      /^Row 0, ?Row 1/
    );
  });

  it("marks a row only while its target is in view", () => {
    useUiStore.setState({ outputInViewTargetKeys: [] });
    const renders = vi.fn();
    render(
      <Profiler id="list" onRender={renders}>
        <StepAttemptList
          {...listProps({
            rows: [row(0, { inViewTargetKey: "a" }), row(1)],
          })}
        />
      </Profiler>
    );
    fireEvent.click(chevron());
    const [first, second] = within(screen.getByRole("list")).getAllByRole(
      "button"
    );
    expect(first).not.toHaveAttribute("data-in-output-view");

    act(() => useUiStore.setState({ outputInViewTargetKeys: ["a"] }));
    expect(first).toHaveAttribute("data-in-output-view", "true");
    expect(second).not.toHaveAttribute("data-in-output-view");

    renders.mockClear();
    act(() => useUiStore.setState({ outputInViewTargetKeys: ["a", "b"] }));
    expect(renders).not.toHaveBeenCalled();
    useUiStore.setState({ outputInViewTargetKeys: [] });
  });
});
