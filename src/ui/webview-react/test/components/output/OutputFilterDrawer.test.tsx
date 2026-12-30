import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OutputFilterDrawer,
  type OutputFilterDrawerProps,
} from "@components/output/OutputFilterDrawer";
import {
  OUTPUT_EVENT_KIND_WRITE_DEBOUNCE_MS,
  resetOutputEventKindFilterWrites,
} from "@hooks/useOutputEventKindFilter";
import { useSettingsStore } from "@store/settingsStore";
import { getOutputFilterEntry, useUiStore } from "@store/uiStore";
import {
  EMPTY_OUTPUT_FILTER_FACETS,
  type OutputFilterFacets,
} from "@utils/outputFilterFacets";
import { shouldExitFocusModeOnKey } from "@utils/focusMode";
import {
  HISTORY_EVENT_KINDS,
  KEYBOARD_KEYS,
  MESSAGE_TYPES,
  OUTPUT_SUBAGENT_SCOPES,
  SUBAGENT_SPAWN_STATES,
} from "@root/types/DashboardConstants";
import { EXECUTION_STATES } from "@root/types/DashboardConstants";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";

const postMessage = vi.hoisted(() => vi.fn());
vi.mock("@hooks/useVsCodeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hooks/useVsCodeApi")>()),
  getVsCodeApi: () => ({ postMessage }),
}));

const ADDRESS = "run:test";

const FACETS: OutputFilterFacets = {
  kinds: new Map([
    [HISTORY_EVENT_KINDS.RESPONSE, { total: 7, byTarget: new Map() }],
    [HISTORY_EVENT_KINDS.BASH, { total: 3, byTarget: new Map() }],
  ]),
  subagents: [
    {
      groupKey: "g1",
      name: "Reviewer",
      handle: "Step 2 · #1",
      ordinal: "1",
      stepLabel: "Step 2",
      depth: 1,
      state: SUBAGENT_SPAWN_STATES.RUNNING,
      rowCount: 5,
      targetKey: "queue:1",
    },
    {
      groupKey: "g2",
      name: "Linter",
      handle: "Step 2 · #2",
      ordinal: "2",
      stepLabel: "Step 2",
      depth: 1,
      state: SUBAGENT_SPAWN_STATES.FAILED,
      rowCount: 2,
      targetKey: "queue:1",
    },
  ],
  childAttempts: [
    {
      key: "queue:0:child:a",
      targetKey: "queue:0",
      stepHandle: "Step 1",
      name: "Build",
      attempt: 1,
      state: EXECUTION_STATES.COMPLETED,
    },
    {
      key: "queue:0:child:b",
      targetKey: "queue:0",
      stepHandle: "Step 1",
      name: "Test",
      attempt: 2,
      state: EXECUTION_STATES.RUNNING,
    },
  ],
};

function renderDrawer(overrides: Partial<OutputFilterDrawerProps> = {}) {
  const props: OutputFilterDrawerProps = {
    addressKey: ADDRESS,
    facets: FACETS,
    steps: [
      { key: "queue:0", label: "Step 1", hidden: false },
      { key: "queue:1", label: "Step 2", hidden: false },
    ],
    contentRowCount: 20,
    visibleContentRowCount: 12,
    isNarrow: false,
    onClose: vi.fn(),
    onScrollToSubagent: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<OutputFilterDrawer {...props} />) };
}

function entry() {
  return getOutputFilterEntry(useUiStore.getState().outputFilters, ADDRESS);
}

function setHiddenKinds(kinds: HistoryEventKind[]) {
  const { globalSettings, setGlobalSettings } = useSettingsStore.getState();
  setGlobalSettings({ ...globalSettings, outputHiddenEventKinds: kinds });
}

describe("OutputFilterDrawer", () => {
  beforeEach(() => {
    postMessage.mockClear();
    resetOutputEventKindFilterWrites();
    useUiStore.getState().resetUi();
    useUiStore.setState({ outputFilters: {} });
    useSettingsStore.getState().resetSettings();
    setHiddenKinds([]);
    useUiStore.setState({ outputHiddenKindsDraft: null });
  });

  afterEach(() => {
    resetOutputEventKindFilterWrites();
    vi.useRealTimers();
  });

  describe("sections", () => {
    it("renders every section when the run has the data", () => {
      renderDrawer();
      for (const name of [
        "Event types",
        "Subagents",
        "Sub-workflows",
        "Steps",
      ]) {
        expect(screen.getByRole("heading", { name })).toBeInTheDocument();
      }
    });

    it("leaves out Subagents and Sub-workflows when there is nothing to show", () => {
      renderDrawer({ facets: EMPTY_OUTPUT_FILTER_FACETS });
      expect(
        screen.getByRole("heading", { name: "Event types" })
      ).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Subagents" })).toBeNull();
      expect(
        screen.queryByRole("heading", { name: "Sub-workflows" })
      ).toBeNull();
    });

    it("says the kinds are saved as a setting", () => {
      renderDrawer();
      expect(
        screen.getByText(/saved as the ui\.outputHiddenEventKinds setting/)
      ).toBeInTheDocument();
    });

    it("takes the full width when the header is narrow", () => {
      const { container } = renderDrawer({ isNarrow: true });
      expect(container.firstElementChild).toHaveClass("inset-x-0");
      expect(container.firstElementChild).not.toHaveClass("w-70");
    });
  });

  describe("step attempts", () => {
    const steps: OutputFilterDrawerProps["steps"] = [
      {
        key: "queue:0",
        label: "Step 1",
        hidden: false,
        attempts: [
          {
            key: "queue:0:run0:attempt0",
            label: "Initial Attempt",
            hidden: true,
          },
          { key: "queue:0:run0:attempt1", label: "Retry 1", hidden: false },
          { key: "queue:0:run0:attempt2", label: "Retry 2", hidden: false },
        ],
      },
      { key: "queue:1", label: "Step 2", hidden: false },
    ];

    it("nests attempt checkboxes, exposes mixed state, and shows all on a mixed step click", () => {
      useUiStore.getState().setOutputAttemptHidden(
        ADDRESS,
        "queue:0",
        "queue:0:run0:attempt0",
        steps[0].attempts!.map(({ key }) => key),
        true
      );
      renderDrawer({ steps });
      const step = screen.getByRole("checkbox", { name: "Show Step 1" });
      expect(step).toBePartiallyChecked();
      expect(
        screen.getByRole("checkbox", {
          name: "Show Initial Attempt for Step 1",
        })
      ).not.toBeChecked();
      expect(
        screen.getByRole("checkbox", { name: "Show Retry 1 for Step 1" })
      ).toBeChecked();
      expect(
        screen.getByRole("checkbox", { name: "Show Step 2" })
      ).toBeChecked();
      fireEvent.click(step);
      expect(entry().hiddenAttemptKeys).toEqual([]);
    });

    it("hides and shows each attempt independently and keeps a one-attempt step unchanged", () => {
      renderDrawer({ steps });
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Show Retry 1 for Step 1" })
      );
      expect(entry().hiddenAttemptKeys).toContain("queue:0:run0:attempt1");
      fireEvent.click(screen.getByRole("checkbox", { name: "Show Step 2" }));
      expect(entry().hiddenTargetKeys).toEqual(["queue:1"]);
      expect(
        screen.queryByRole("checkbox", { name: "Show Retry 1 for Step 2" })
      ).toBeNull();
    });

    it("shows a step whose only attempt left is hidden with one click", () => {
      const [initial, retry] = steps[0].attempts!;
      useUiStore
        .getState()
        .setOutputAttemptHidden(
          ADDRESS,
          "queue:0",
          initial.key,
          [initial.key, retry.key],
          true
        );
      renderDrawer({
        steps: [{ ...steps[0], hidden: true, attempts: [initial] }],
      });
      const step = screen.getByRole("checkbox", { name: "Show Step 1" });
      expect(step).not.toBeChecked();
      fireEvent.click(step);
      expect(entry().hiddenAttemptKeys).toEqual([]);
      expect(entry().hiddenTargetKeys).toEqual([]);
    });

    it("shows one attempt of a step that is hidden as a whole", () => {
      useUiStore.getState().toggleHiddenOutputTarget(ADDRESS, "queue:0");
      renderDrawer({
        steps: steps.map((step) => ({
          ...step,
          hidden: step.key === "queue:0",
          attempts: step.attempts?.map((attempt) => ({
            ...attempt,
            hidden: true,
          })),
        })),
      });
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Show Retry 1 for Step 1" })
      );
      expect(entry().hiddenTargetKeys).toEqual([]);
      expect(entry().hiddenAttemptKeys).toEqual([
        "queue:0:run0:attempt0",
        "queue:0:run0:attempt2",
      ]);
    });

    it("shows the hidden step's checkbox cleared when all attempts are hidden", () => {
      const allHidden = steps.map((step) => ({
        ...step,
        attempts: step.attempts?.map((attempt) => ({
          ...attempt,
          hidden: true,
        })),
        hidden: step.key === "queue:0",
      }));
      renderDrawer({ steps: allHidden });
      expect(
        screen.getByRole("checkbox", { name: "Show Step 1" })
      ).not.toBeChecked();
    });

    it("counts hidden steps and attempts in the footer", () => {
      useUiStore.getState().setOutputAttemptHidden(
        ADDRESS,
        "queue:0",
        "queue:0:run0:attempt0",
        steps[0].attempts!.map(({ key }) => key),
        true
      );
      renderDrawer({
        steps: [
          {
            ...steps[0],
            attempts: steps[0].attempts!.map((attempt) => ({
              ...attempt,
              hidden: attempt.key.endsWith("attempt0"),
            })),
          },
          { ...steps[1], hidden: true },
        ],
      });
      expect(screen.getByText(/Showing 12 of 20 events/)).toHaveTextContent(
        "Showing 12 of 20 events · 1 step and 1 attempt hidden"
      );
    });
  });

  describe("event types", () => {
    it("shows facet counts and dims kinds with none", () => {
      renderDrawer();
      const response = screen.getByRole("checkbox", { name: "Response" });
      expect(response.parentElement).not.toHaveAttribute("data-dimmed");
      expect(response).toHaveAccessibleDescription("7");
      const thinking = screen.getByRole("checkbox", { name: "Thinking" });
      expect(thinking).toBeInTheDocument();
      expect(thinking.parentElement).toHaveAttribute("data-dimmed", "true");
    });

    it("ticks and unticks a kind through the setting", () => {
      vi.useFakeTimers();
      renderDrawer();
      const bash = screen.getByRole("checkbox", { name: "Bash" });
      expect(bash).toBeChecked();

      fireEvent.click(bash);
      expect(screen.getByRole("checkbox", { name: "Bash" })).not.toBeChecked();
      expect(useUiStore.getState().outputHiddenKindsDraft).toEqual([
        HISTORY_EVENT_KINDS.BASH,
      ]);

      act(() => {
        vi.advanceTimersByTime(OUTPUT_EVENT_KIND_WRITE_DEBOUNCE_MS);
      });
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage.mock.calls[0][0]).toMatchObject({
        type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
        path: "ui.outputHiddenEventKinds",
        value: ["bash"],
      });
    });

    it("hides every other kind with Only", () => {
      renderDrawer();
      fireEvent.click(
        screen.getByRole("button", { name: "Show only Response" })
      );
      const hidden = useUiStore.getState().outputHiddenKindsDraft ?? [];
      expect(hidden).not.toContain(HISTORY_EVENT_KINDS.RESPONSE);
      expect(hidden).toContain(HISTORY_EVENT_KINDS.BASH);
      expect(hidden.length).toBeGreaterThan(5);
    });

    it("styles Only as a secondary button that touchscreens always show", () => {
      renderDrawer();
      const only = screen.getByRole("button", { name: "Show only Response" });
      // jsdom evaluates no media queries, so check the classes that apply.
      expect(only).toHaveClass(
        "bg-btn-secondary-bg",
        "text-btn-secondary-fg",
        "opacity-0",
        "group-hover:opacity-100",
        "pointer-coarse:opacity-100"
      );
      expect(only).not.toHaveClass("text-link-fg");
    });

    it("toggles a whole group from its header", () => {
      renderDrawer();
      const group = screen.getByRole("checkbox", { name: "Script events" });
      fireEvent.click(group);
      expect(useUiStore.getState().outputHiddenKindsDraft).toEqual(
        expect.arrayContaining([
          HISTORY_EVENT_KINDS.SCRIPT,
          HISTORY_EVENT_KINDS.PRE_CONDITION,
          HISTORY_EVENT_KINDS.END_CONDITION,
        ])
      );
      fireEvent.click(screen.getByRole("checkbox", { name: "Script events" }));
      expect(useUiStore.getState().outputHiddenKindsDraft).toEqual([]);
    });

    it("resets the kinds from the section's Reset link", () => {
      setHiddenKinds([HISTORY_EVENT_KINDS.BASH]);
      renderDrawer();
      fireEvent.click(screen.getByRole("button", { name: "Reset" }));
      expect(useUiStore.getState().outputHiddenKindsDraft).toEqual([]);
    });
  });

  describe("subagents", () => {
    it("sets the scope", () => {
      renderDrawer();
      expect(screen.getByRole("radio", { name: "All" })).toBeChecked();
      fireEvent.click(screen.getByRole("radio", { name: "Main agent" }));
      expect(entry().subagentScope).toBe(OUTPUT_SUBAGENT_SCOPES.MAIN);
    });

    it("hides and shows one subagent", () => {
      renderDrawer();
      const box = screen.getByRole("checkbox", {
        name: "Show output of subagent Reviewer",
      });
      expect(box).toBeChecked();
      fireEvent.click(box);
      expect(entry().hiddenSubagentKeys).toEqual(["g1"]);
      expect(
        screen.getByRole("checkbox", {
          name: "Show output of subagent Reviewer",
        })
      ).not.toBeChecked();
    });

    it("shows a child of a hidden subagent as unticked and disabled", () => {
      const nested = {
        ...FACETS.subagents[0],
        groupKey: "g1.1",
        name: "Helper",
        handle: "Step 2 · #1.1",
        ordinal: "1.1",
        depth: 2,
      };
      renderDrawer({
        facets: { ...FACETS, subagents: [FACETS.subagents[0], nested] },
      });
      const child = screen.getByRole("checkbox", {
        name: "Show output of subagent Helper",
      });
      expect(child).toBeChecked();
      expect(child).toBeEnabled();

      fireEvent.click(
        screen.getByRole("checkbox", {
          name: "Show output of subagent Reviewer",
        })
      );

      const hiddenChild = screen.getByRole("checkbox", {
        name: "Show output of subagent Helper",
      });
      expect(hiddenChild).not.toBeChecked();
      expect(hiddenChild).toBeDisabled();
      expect(entry().hiddenSubagentKeys).toEqual(["g1"]);
    });

    it("hides the other subagents with Only", () => {
      renderDrawer();
      fireEvent.click(
        screen.getByRole("button", { name: "Show only subagent Reviewer" })
      );
      expect(entry().hiddenSubagentKeys).toEqual(["g2"]);
    });

    it("groups under the step heading and shows state and count", () => {
      renderDrawer();
      expect(screen.getAllByText("Step 2").length).toBeGreaterThan(1);
      expect(screen.getByRole("img", { name: "Failed" })).toBeInTheDocument();
      expect(screen.getAllByTitle("5 events").length).toBeGreaterThan(0);
    });

    it("renders the short handle from the ordinal", () => {
      renderDrawer();
      const goTo = screen.getByRole("button", {
        name: "Go to subagent Reviewer",
      });
      expect(goTo).toHaveTextContent("Reviewer#1");
      expect(goTo).not.toHaveTextContent("Step 2");
    });

    it("labels subagent state in words", () => {
      renderDrawer();
      expect(screen.getByRole("img", { name: "Failed" })).toBeInTheDocument();
      expect(
        screen.getAllByRole("img", { name: "Running" }).length
      ).toBeGreaterThan(0);
    });

    it("scrolls to the spawn card from the name", () => {
      const { props } = renderDrawer();
      fireEvent.click(
        screen.getByRole("button", { name: "Go to subagent Linter" })
      );
      expect(props.onScrollToSubagent).toHaveBeenCalledWith("g2");
    });
  });

  describe("sub-workflows", () => {
    it("shows each attempt's state as a label with a dot", () => {
      renderDrawer();
      expect(screen.getByText(/attempt 1 · Completed/)).toBeInTheDocument();
      expect(screen.getByText(/attempt 2 · Running/)).toBeInTheDocument();
      // One dot per subagent plus one per attempt.
      expect(screen.getAllByRole("img", { name: "Running" })).toHaveLength(2);
    });

    it("hides one attempt's output", () => {
      renderDrawer();
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: "Show output of Build, Step 1, attempt 1",
        })
      );
      expect(entry().hiddenChildOutputKeys).toEqual(["queue:0:child:a"]);
    });

    it("toggles every attempt from the heading", () => {
      renderDrawer();
      const all = screen.getByRole("checkbox", {
        name: "All sub-workflow output",
      });
      fireEvent.click(all);
      expect(entry().hiddenChildOutputKeys).toEqual([
        "queue:0:child:a",
        "queue:0:child:b",
      ]);
      fireEvent.click(
        screen.getByRole("checkbox", { name: "All sub-workflow output" })
      );
      expect(entry().hiddenChildOutputKeys).toEqual([]);
    });
  });

  describe("steps", () => {
    it("hides a step through the shared step filter", () => {
      renderDrawer();
      fireEvent.click(screen.getByRole("checkbox", { name: "Show Step 2" }));
      expect(entry().hiddenTargetKeys).toEqual(["queue:1"]);
    });

    it("shows a hidden step as unticked", () => {
      renderDrawer({
        steps: [{ key: "queue:0", label: "Step 1", hidden: true }],
      });
      expect(
        screen.getByRole("checkbox", { name: "Show Step 1" })
      ).not.toBeChecked();
    });
  });

  describe("footer", () => {
    it("reads the built row counts", () => {
      renderDrawer();
      expect(screen.getByText("Showing 12 of 20 events")).toBeInTheDocument();
    });

    it("adds the hidden step count", () => {
      renderDrawer({
        steps: [
          { key: "queue:0", label: "Step 1", hidden: true },
          { key: "queue:1", label: "Step 2", hidden: true },
        ],
      });
      expect(
        screen.getByText("Showing 12 of 20 events · 2 steps hidden")
      ).toBeInTheDocument();
    });

    it("uses the singular for one hidden step", () => {
      renderDrawer({
        steps: [{ key: "queue:0", label: "Step 1", hidden: true }],
      });
      expect(
        screen.getByText("Showing 12 of 20 events · 1 step hidden")
      ).toBeInTheDocument();
    });

    it("disables Clear all when nothing is filtered", () => {
      renderDrawer();
      expect(screen.getByRole("button", { name: "Clear all" })).toBeDisabled();
    });

    it("clears every dimension, including the kind setting", () => {
      setHiddenKinds([HISTORY_EVENT_KINDS.BASH]);
      useUiStore.getState().setSubagentScope(ADDRESS, "main");
      useUiStore.getState().toggleHiddenOutputTarget(ADDRESS, "queue:1");
      renderDrawer();
      fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
      expect(entry().subagentScope).toBe(OUTPUT_SUBAGENT_SCOPES.ALL);
      expect(entry().hiddenTargetKeys).toEqual([]);
      expect(useUiStore.getState().outputHiddenKindsDraft).toEqual([]);
    });
  });

  describe("closing", () => {
    it("closes on Escape and claims the key", () => {
      const { props } = renderDrawer();
      const event = new KeyboardEvent("keydown", {
        key: KEYBOARD_KEYS.ESCAPE,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        document.body.dispatchEvent(event);
      });
      expect(props.onClose).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
    });

    it("closes before focus mode, which skips a claimed Escape", () => {
      const { props } = renderDrawer();
      const seenByFocusMode: boolean[] = [];
      const listener = (event: KeyboardEvent) =>
        seenByFocusMode.push(shouldExitFocusModeOnKey(event));
      document.addEventListener("keydown", listener);
      fireEvent.keyDown(document.body, { key: KEYBOARD_KEYS.ESCAPE });
      document.removeEventListener("keydown", listener);
      expect(props.onClose).toHaveBeenCalledTimes(1);
      expect(seenByFocusMode).toEqual([false]);
    });

    it("ignores an Escape pressed inside an unrelated dialog", () => {
      const { props } = renderDrawer();
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      const input = document.createElement("input");
      dialog.appendChild(input);
      document.body.appendChild(dialog);
      fireEvent.keyDown(input, { key: KEYBOARD_KEYS.ESCAPE });
      dialog.remove();
      expect(props.onClose).not.toHaveBeenCalled();
    });

    it("leaves an Escape pressed in the find bar to the find bar", () => {
      const { props } = renderDrawer();
      const search = document.createElement("div");
      search.setAttribute("role", "search");
      const input = document.createElement("input");
      search.appendChild(input);
      document.body.appendChild(search);
      fireEvent.keyDown(input, { key: KEYBOARD_KEYS.ESCAPE });
      search.remove();
      expect(props.onClose).not.toHaveBeenCalled();
    });

    it("moves focus into the drawer when it opens", () => {
      renderDrawer();
      expect(
        screen.getByRole("complementary", { name: "Output filters" })
      ).toHaveFocus();
    });

    it("closes from the exit button and keeps the filter", () => {
      useUiStore.getState().toggleHiddenOutputTarget(ADDRESS, "queue:1");
      const { props } = renderDrawer();
      fireEvent.click(
        screen.getByRole("button", { name: "Close output filters" })
      );
      expect(props.onClose).toHaveBeenCalledTimes(1);
      expect(entry().hiddenTargetKeys).toEqual(["queue:1"]);
    });

    it("slides down on open, unless the user prefers reduced motion", () => {
      renderDrawer();
      const drawer = screen.getByRole("complementary", {
        name: "Output filters",
      });
      expect(drawer).toHaveClass("motion-safe:animate-modal-enter");
      expect(drawer).not.toHaveAttribute("inert");
      // The outer box clips the slide so it never covers the output header.
      expect(drawer.parentElement).toHaveClass("overflow-hidden");
    });

    it("slides back up while closing, inert and ignoring Escape", () => {
      const { props } = renderDrawer({ closing: true });
      const drawer = screen.getByRole("complementary", {
        name: "Output filters",
        hidden: true,
      });
      expect(drawer).toHaveClass(
        "animate-modal-exit",
        "motion-reduce:invisible"
      );
      expect(drawer).toHaveAttribute("inert");
      fireEvent.keyDown(document.body, { key: KEYBOARD_KEYS.ESCAPE });
      expect(props.onClose).not.toHaveBeenCalled();
    });
  });

  it("names the drawer for assistive tech", () => {
    renderDrawer();
    expect(
      screen.getByRole("complementary", { name: "Output filters" })
    ).toBeInTheDocument();
  });
});
