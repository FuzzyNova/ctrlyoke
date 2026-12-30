import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FINAL_STEP_PHASES,
  KEYBOARD_KEYS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { useStepsPanelFollowOutput } from "@hooks/useStepsPanelFollowOutput";
import { useUiStore } from "@store/uiStore";
import {
  setActiveOutputNavigationController,
  type OutputNavigationController,
} from "@utils/outputNavigation";
import { getTargetKey } from "@utils/outputProjection";
import { OUTPUT_AUTOSCROLL_GLIDE_DURATION_MS } from "@utils/outputMotion";
import { OUTPUT_USER_SCROLL_INPUT_GRACE_MS } from "@utils/outputScrollConstants";

const VIEWPORT = 400;
const CONTENT = 2000;
const ROW_SPACING = 100;
const ROW_HEIGHT = 60;

const step = (index: number) =>
  getTargetKey({ kind: FINAL_STEP_PHASES.QUEUE, index });
const pass = (index: number) =>
  getTargetKey({ kind: FINAL_STEP_PHASES.FINAL_STEP, index });

function List({ isDragging }: { isDragging: boolean }) {
  const ref = useStepsPanelFollowOutput(isDragging);
  return (
    <div ref={ref} data-testid="list">
      {Array.from({ length: 20 }, (_, index) => (
        <div key={index} data-workflow-step-index={index}>
          <button type="button">{`row ${index}`}</button>
        </div>
      ))}
      <button type="button" data-final-pass-divider={0}>
        pass
      </button>
    </div>
  );
}

let frames: Map<number, FrameRequestCallback>;
let nextFrame = 0;
let now = 0;

function runFrames() {
  act(() => {
    const due = [...frames.values()];
    frames.clear();
    due.forEach((callback) => callback(now));
  });
}

/** Ends a running glide in one step. */
function finishGlide() {
  now += OUTPUT_AUTOSCROLL_GLIDE_DURATION_MS;
  runFrames();
}

/** Runs the pending frame, then the glide it may start. */
function settle() {
  runFrames();
  finishGlide();
}

interface ListLayout {
  element: HTMLElement;
  /** Every `scrollTop` written, by the hook or by the test's own scrolls. */
  writes: number[];
  scrollTop: () => number;
  /** A scroll that did not come from the hook: the browser moved the list. */
  scrollTo: (top: number) => void;
  setRow: (element: Element, top: number, height?: number) => void;
  unmount: () => void;
  setDragging: (isDragging: boolean) => void;
}

function renderList(): ListLayout {
  const view = render(<List isDragging={false} />);
  const element = view.getByTestId("list");
  let scrollTop = 0;
  const writes: number[] = [];
  Object.defineProperties(element, {
    clientHeight: { configurable: true, value: VIEWPORT },
    scrollHeight: { configurable: true, value: CONTENT },
    scrollTop: {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
        writes.push(value);
      },
    },
  });
  element.getBoundingClientRect = () => new DOMRect(0, 0, 300, VIEWPORT);
  const setRow = (row: Element, top: number, height = ROW_HEIGHT) => {
    row.getBoundingClientRect = () =>
      new DOMRect(0, top - scrollTop, 300, height);
  };
  element
    .querySelectorAll("[data-workflow-step-index]")
    .forEach((row, index) => setRow(row, index * ROW_SPACING));
  setRow(element.querySelector("[data-final-pass-divider]")!, 1500, 20);
  return {
    element,
    writes,
    scrollTop: () => scrollTop,
    scrollTo: (top) => {
      scrollTop = top;
      fireEvent.scroll(element);
    },
    setRow,
    unmount: view.unmount,
    setDragging: (isDragging) =>
      view.rerender(<List isDragging={isDragging} />),
  };
}

function startReading(key: string | null) {
  act(() => {
    useUiStore
      .getState()
      .setOutputInViewTargetKeys(key === null ? [] : [key], key);
  });
  runFrames();
}

function read(key: string | null) {
  startReading(key);
  finishGlide();
}

/** A user scroll that hides the row being read, long after our own writes. */
function userScrollTo(list: ListLayout, top: number) {
  now += OUTPUT_USER_SCROLL_INPUT_GRACE_MS * 2;
  fireEvent.wheel(list.element);
  list.scrollTo(top);
  now += OUTPUT_USER_SCROLL_INPUT_GRACE_MS * 2;
}

beforeEach(() => {
  frames = new Map();
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  useUiStore.setState({
    outputInViewTargetKeys: [],
    outputReadingTargetKey: null,
    displayedViewAddress: null,
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  setActiveOutputNavigationController(null);
  vi.restoreAllMocks();
});

describe("useStepsPanelFollowOutput scrolling", () => {
  it("leaves a row inside the comfort band alone", () => {
    const list = renderList();
    read(step(1));
    expect(list.writes).toEqual([]);
  });

  it("scrolls the minimum distance for a row just outside the band", () => {
    const list = renderList();
    read(step(3));
    expect(list.scrollTop()).toBe(8);
    list.scrollTo(100);
    read(step(1));
    expect(list.scrollTop()).toBe(52);
  });

  it("places a far-away row a third of the way down", () => {
    const list = renderList();
    read(step(10));
    expect(list.scrollTop()).toBeCloseTo(1000 - VIEWPORT / 3);
  });

  it("clamps to the scroll range", () => {
    const list = renderList();
    read(step(19));
    expect(list.scrollTop()).toBe(CONTENT - VIEWPORT);
  });

  it("aligns the top of a row taller than the band", () => {
    const list = renderList();
    list.setRow(
      list.element.querySelector('[data-workflow-step-index="5"]')!,
      500,
      500
    );
    read(step(5));
    expect(list.scrollTop()).toBe(452);
  });

  it("shows a pass at its divider", () => {
    const list = renderList();
    read(pass(0));
    expect(list.scrollTop()).toBeCloseTo(1500 - VIEWPORT / 3);
  });

  it("does nothing for the footer's pass or a null key, and keeps following", () => {
    const list = renderList();
    read(pass(3));
    read(null);
    userScrollTo(list, 0);
    expect(list.writes).toEqual([]);
    read(step(10));
    expect(list.writes).toHaveLength(1);
  });

  it("does not scroll because the panel scrolled", () => {
    const list = renderList();
    read(step(1));
    list.scrollTo(900);
    userScrollTo(list, 0);
    runFrames();
    expect(list.writes).toEqual([]);
  });

  it("does not move a fully visible row the user clicked", () => {
    const list = renderList();
    fireEvent.click(list.element.querySelector("button")!.parentElement!);
    fireEvent.click(
      list.element.querySelector('[data-workflow-step-index="3"] button')!
    );
    read(step(3));
    expect(list.writes).toEqual([]);
    // The click is spent: scrolling the output back there follows as usual.
    read(step(1));
    read(step(3));
    expect(list.scrollTop()).toBe(8);
  });

  it("keeps one frame pending and cancels it on unmount", () => {
    const list = renderList();
    act(() => {
      useUiStore.getState().setOutputInViewTargetKeys([step(10)]);
      useUiStore.getState().setOutputInViewTargetKeys([step(11)]);
    });
    expect(frames.size).toBe(1);
    list.unmount();
    expect(frames.size).toBe(0);
  });

  it("catches up with the step already being read when the list appears", () => {
    useUiStore.getState().setOutputInViewTargetKeys([step(10)]);
    const list = renderList();
    settle();
    expect(list.writes).toHaveLength(1);
  });
});

describe("useStepsPanelFollowOutput gliding", () => {
  /** Runs one frame of a glide; the browser then reports the scroll. */
  const advance = (list: ListLayout, ms: number) => {
    now += ms;
    runFrames();
    fireEvent.scroll(list.element);
  };
  /** A list that has already landed on its first step. */
  const renderLandedList = () => {
    const list = renderList();
    read(step(1));
    return list;
  };

  it("moves through the positions in between", () => {
    const list = renderLandedList();
    startReading(step(5));
    for (let i = 0; i < 10; i++) advance(list, 30);

    expect(list.writes).toHaveLength(10);
    expect(list.writes).toEqual([...list.writes].sort((a, b) => a - b));
    expect(list.writes[4]).toBeGreaterThan(0);
    expect(list.writes[4]).toBeLessThan(208);
    expect(list.scrollTop()).toBe(208);
    expect(frames.size).toBe(0);
  });

  it("carries on to a newer step without stopping", () => {
    const list = renderLandedList();
    startReading(step(5));
    advance(list, 100);
    advance(list, 16);
    const [before, after] = list.writes.slice(-2);
    startReading(step(6));
    advance(list, 16);

    const speed = (after - before) / 16;
    expect((list.scrollTop() - after) / 16).toBeGreaterThan(speed * 0.8);
    settle();
    expect(list.scrollTop()).toBe(308);
  });

  it("turns back for a step that the glide would hide", () => {
    const list = renderLandedList();
    startReading(step(5));
    advance(list, 100);
    startReading(step(1));
    settle();
    expect(list.scrollTop()).toBe(52);
  });

  it.each([
    ["the wheel", (element: HTMLElement) => fireEvent.wheel(element)],
    ["a touch", (element: HTMLElement) => fireEvent.touchStart(element)],
    [
      "a press on a row",
      (element: HTMLElement) =>
        fireEvent.pointerDown(element.querySelector("button")!),
    ],
    [
      "a scroll key",
      (element: HTMLElement) =>
        fireEvent.keyDown(element, { key: KEYBOARD_KEYS.PAGE_DOWN }),
    ],
  ])("stops for %s", (_name, input) => {
    const list = renderLandedList();
    startReading(step(10));
    advance(list, 100);
    const stoppedAt = list.scrollTop();
    input(list.element);
    settle();
    expect(list.scrollTop()).toBe(stoppedAt);
  });

  it("is not taken for the user's scroll just after one", () => {
    const list = renderLandedList();
    fireEvent.wheel(list.element);
    list.scrollTo(20);
    startReading(step(10));
    advance(list, 50);
    // Still out of sight, so a user scroll here would stop the following.
    startReading(step(14));
    settle();
    expect(list.scrollTop()).toBeCloseTo(1460 - (VIEWPORT - 48));
  });

  it("aims again when something else moves the list", () => {
    const list = renderLandedList();
    startReading(step(10));
    advance(list, 100);
    list.scrollTo(300);
    settle();
    settle();
    expect(list.scrollTop()).toBeCloseTo(1000 - VIEWPORT / 3);
  });

  it("stops when a drag starts or the list goes away", () => {
    const list = renderLandedList();
    startReading(step(10));
    list.setDragging(true);
    expect(frames.size).toBe(0);
    list.setDragging(false);
    startReading(step(11));
    expect(frames.size).toBe(1);
    list.unmount();
    expect(frames.size).toBe(0);
  });

  it("lands at once in a new list or view, and with reduced motion", () => {
    const list = renderList();
    startReading(step(5));
    expect(list.scrollTop()).toBe(208);

    act(() => {
      useUiStore.setState({
        displayedViewAddress: {
          workflowKey: "other" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
      });
    });
    startReading(step(6));
    expect(list.scrollTop()).toBe(308);

    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
    } as MediaQueryList);
    startReading(step(7));
    expect(list.scrollTop()).toBe(408);
  });
});

describe("useStepsPanelFollowOutput disarming", () => {
  it.each([
    ["the wheel", (element: HTMLElement) => fireEvent.wheel(element)],
    ["touch", (element: HTMLElement) => fireEvent.touchMove(element)],
    [
      "a scroll key",
      (element: HTMLElement) =>
        fireEvent.keyDown(element, { key: KEYBOARD_KEYS.PAGE_DOWN }),
    ],
  ])("stops when %s hides the row, until it is visible", (_name, input) => {
    const list = renderList();
    read(step(1));
    input(list.element);
    list.scrollTo(900);
    read(step(2));
    expect(list.writes).toEqual([]);

    // Scrolled back to it, however long after.
    now += OUTPUT_USER_SCROLL_INPUT_GRACE_MS * 2;
    list.scrollTo(0);
    read(step(10));
    expect(list.writes).toHaveLength(1);
  });

  it("follows again when the step being read becomes a visible row", () => {
    const list = renderList();
    read(step(1));
    userScrollTo(list, 900);
    read(step(12));
    // Visible but below the band.
    expect(list.scrollTop()).toBeGreaterThan(900);
  });

  it("stops while a scrollbar drag hides the row, until the release", () => {
    const list = renderList();
    read(step(1));
    fireEvent.pointerDown(list.element);
    list.scrollTo(900);
    fireEvent.pointerUp(window);
    read(step(2));
    expect(list.writes).toEqual([]);
  });

  it("keeps following after a release, or a press on a row", () => {
    const list = renderList();
    read(step(1));
    fireEvent.pointerDown(list.element);
    fireEvent.pointerCancel(window);
    list.scrollTo(900);
    fireEvent.pointerDown(list.element.querySelector("button")!);
    list.scrollTo(901);
    read(step(2));
    expect(list.writes).toHaveLength(1);
  });

  it("keeps following after a user scroll that leaves the row visible", () => {
    const list = renderList();
    read(step(1));
    userScrollTo(list, 50);
    read(step(10));
    expect(list.writes).toHaveLength(1);
  });

  it("is not disarmed by its own scroll or a layout correction", () => {
    const list = renderList();
    read(step(10));
    // The echo of that write, then the browser moving the list by itself.
    fireEvent.scroll(list.element);
    now += OUTPUT_USER_SCROLL_INPUT_GRACE_MS * 2;
    list.scrollTo(0);
    read(step(11));
    expect(list.writes).toHaveLength(2);
  });

  it("counts momentum scrolling as the user's", () => {
    const list = renderList();
    read(step(1));
    fireEvent.touchMove(list.element);
    for (const top of [10, 20, 900]) {
      now += OUTPUT_USER_SCROLL_INPUT_GRACE_MS - 1;
      list.scrollTo(top);
    }
    read(step(2));
    expect(list.writes).toEqual([]);
  });

  it("turns on again when the view switches", () => {
    const list = renderList();
    read(step(1));
    userScrollTo(list, 900);
    act(() => {
      useUiStore.setState({
        displayedViewAddress: {
          workflowKey: "other" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
      });
    });
    read(step(2));
    expect(list.writes).toHaveLength(1);
  });
});

describe("useStepsPanelFollowOutput waiting", () => {
  it("holds still during a step drag, then catches up", () => {
    const list = renderList();
    list.setDragging(true);
    read(step(10));
    expect(list.writes).toEqual([]);
    list.setDragging(false);
    settle();
    expect(list.writes).toHaveLength(1);
  });

  it("does not scroll after a drag that missed nothing", () => {
    const list = renderList();
    read(step(1));
    list.scrollTo(900);
    list.setDragging(true);
    list.setDragging(false);
    runFrames();
    expect(list.writes).toEqual([]);
  });

  it.each([
    ["menu", '<div role="menu"></div>'],
    ["dialog", '<div><div role="dialog" aria-modal="true"></div></div>'],
  ])("holds still while a %s is open, then catches up", async (_name, html) => {
    const list = renderList();
    const host = document.createElement("template");
    host.innerHTML = html;
    const overlay = host.content.firstElementChild!;
    document.body.appendChild(overlay);
    read(step(10));
    expect(list.writes).toEqual([]);

    overlay.remove();
    await act(async () => {});
    settle();
    expect(list.writes).toHaveLength(1);
  });

  it("waits for a navigation to settle, then uses the newest step", () => {
    let pending = true;
    setActiveOutputNavigationController({
      scrollToRowIndex: vi.fn(),
      scrollToTarget: vi.fn(),
      scrollToAttempt: vi.fn(),
      getTargetScrollFraction: () => null,
      isNavigationPending: () => pending,
    } satisfies OutputNavigationController);
    const list = renderList();
    read(step(19));
    read(step(10));
    expect(list.writes).toEqual([]);

    pending = false;
    settle();
    expect(list.writes).toEqual([1000 - VIEWPORT / 3]);
    expect(frames.size).toBe(0);
  });
});
