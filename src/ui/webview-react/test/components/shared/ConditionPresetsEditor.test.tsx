import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LISTBOX_OPTION_VALUE_ATTRIBUTE } from "@hooks/useListboxKeyboardNavigation";
import { ConditionPresetsEditor } from "@components/shared/ConditionPresetsEditor";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import {
  CONDITION_ACTIONS,
  CONDITION_PRESET_USED_AS,
  CONDITION_USE_SITES,
} from "@root/types/DashboardConstants";

// The real editor is covered by its own tests; here it only has to receive the
// right variant and report edits.
vi.mock("@components/shared/ScriptConditionEditor", () => ({
  ScriptConditionEditor: ({
    variant,
    value,
    onChange,
  }: {
    variant: string;
    value: Record<string, unknown>;
    onChange: (next: Record<string, unknown>) => void;
  }) => (
    <div data-testid="script-editor" data-variant={variant}>
      <button
        type="button"
        onClick={() => onChange({ ...value, script: "edited" })}
      >
        edit script
      </button>
      <button
        type="button"
        onClick={() => {
          const { onFail: _drop, ...rest } = value;
          onChange({ ...rest, script: "no-on-fail" });
        }}
      >
        clear on fail
      </button>
    </div>
  ),
}));

const committed: ConditionPreset = {
  usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
  script: "git status --porcelain",
  onFail: CONDITION_ACTIONS.RETRY,
  maxRetries: 3,
  retryPrompt: "commit",
  passRetryPrompt: "again",
  resumeSessionOnRetry: false,
};
const gate: ConditionPreset = {
  usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
  script: "test -f x",
  onFail: CONDITION_ACTIONS.SKIP_PROMPT,
};
const typecheck: ConditionPreset = {
  usedAs: CONDITION_PRESET_USED_AS.ANY,
  script: "npm run typecheck",
  onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
  params: ["FILE"],
};
const value = { committed, gate, typecheck };

afterEach(cleanup);

function renderEditor(
  props: Partial<React.ComponentProps<typeof ConditionPresetsEditor>> = {}
) {
  const onChange = vi.fn();
  const utils = render(
    <ConditionPresetsEditor value={value} onChange={onChange} {...props} />
  );
  return { onChange, ...utils };
}

function expand(name: string): void {
  fireEvent.click(screen.getByRole("button", { name: `${name} preset` }));
}

function lastValue(onChange: ReturnType<typeof vi.fn>) {
  return onChange.mock.calls[onChange.mock.calls.length - 1]?.[0] as Record<
    string,
    ConditionPreset
  >;
}

describe("ConditionPresetsEditor", () => {
  it("renders collapsed rows with name, usedAs chip, use count and script", () => {
    renderEditor({ useCounts: { committed: 2, gate: 1 } });
    const row = screen.getByTestId("condition-presets-row-committed");
    expect(row.textContent).toContain("committed");
    expect(row.textContent).toContain("2 uses");
    expect(row.textContent).toContain("git status --porcelain");
    expect(
      screen.getByTestId("condition-presets-committed-used-as-chip").textContent
    ).toBe("end");
    expect(
      screen.getByTestId("condition-presets-row-gate").textContent
    ).toContain("1 use");
    expect(
      screen.getByTestId("condition-presets-row-typecheck").textContent
    ).toContain("unused");
    expect(
      screen.getByTestId("condition-presets-committed-script").className
    ).toContain("font-mono");
    expect(screen.queryByTestId("script-editor")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("expands a row to the Used as select, matching editor variant and params", () => {
    renderEditor();
    expand("typecheck");
    expect(screen.getByTestId("script-editor").dataset.variant).toBe(
      CONDITION_USE_SITES.SCRIPT_STEP
    );
    expect(
      screen.getByRole("button", { name: /Used as for typecheck/ }).textContent
    ).toContain("Any (pre, end or script step)");
    expect(screen.getByTestId("condition-presets-typecheck-params-chip-FILE"));
    expect(
      screen
        .getByRole("button", { name: "typecheck preset" })
        .getAttribute("aria-expanded")
    ).toBe("true");
  });

  it("uses the end and pre-condition variants", () => {
    renderEditor();
    expand("committed");
    expect(screen.getByTestId("script-editor").dataset.variant).toBe(
      CONDITION_USE_SITES.END_CONDITION
    );
    cleanup();
    renderEditor();
    expand("gate");
    expect(screen.getByTestId("script-editor").dataset.variant).toBe(
      CONDITION_USE_SITES.PRE_CONDITION
    );
  });

  it("opens the row named by expandedName", () => {
    renderEditor({ expandedName: "gate" });
    expect(screen.getByTestId("script-editor").dataset.variant).toBe(
      CONDITION_USE_SITES.PRE_CONDITION
    );
  });

  it("renders a leading slot only when asked", () => {
    renderEditor({
      renderLeading: (name) => <span data-testid={`lead-${name}`}>x</span>,
    });
    expect(screen.getByTestId("lead-committed")).toBeTruthy();
  });

  it("renders details below the name line, outside the header button", () => {
    renderEditor({
      renderLeading: (name) => <span data-testid={`lead-${name}`}>x</span>,
      renderDetails: (name) => (
        <span data-testid={`detail-${name}`}>Workflow only</span>
      ),
    });
    const header = screen.getByRole("button", { name: "committed preset" });
    const detail = screen.getByTestId("detail-committed");
    expect(header.contains(detail)).toBe(false);
    // Line 1 holds the leading slot and the header; details sit after it.
    expect(header.parentElement!.contains(detail)).toBe(false);
    expect(
      header.parentElement!.contains(screen.getByTestId("lead-committed"))
    ).toBe(true);
  });

  function chooseUsedAs(name: string, label: RegExp): void {
    fireEvent.click(
      screen.getByRole("button", { name: `Used as for ${name}` })
    );
    const row = Array.from(
      document.querySelectorAll<HTMLElement>(
        `[${LISTBOX_OPTION_VALUE_ATTRIBUTE}]`
      )
    ).find((el) => label.test(el.textContent ?? ""));
    if (!row) throw new Error(`no option ${label}`);
    fireEvent.click(row.querySelector("button")!);
  }

  it("strips end-only fields and retry when an end condition becomes a pre-condition", () => {
    const { onChange } = renderEditor();
    expand("committed");
    chooseUsedAs("committed", /^Pre-condition/);
    const next = lastValue(onChange).committed;
    expect(next).toEqual({
      usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
      script: "git status --porcelain",
    });
  });

  it("strips skipPrompt and sets a default onFail when a pre-condition becomes any", () => {
    const { onChange } = renderEditor({
      value: { gate: { ...gate, onPass: CONDITION_ACTIONS.SKIP_PROMPT } },
    });
    expand("gate");
    chooseUsedAs("gate", /^Any/);
    expect(lastValue(onChange).gate).toEqual({
      usedAs: CONDITION_PRESET_USED_AS.ANY,
      script: "test -f x",
      onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
    });
  });

  it("keeps fields valid for the kind when changing to an end condition", () => {
    const { onChange } = renderEditor();
    expand("typecheck");
    chooseUsedAs("typecheck", /^End condition/);
    expect(lastValue(onChange).typecheck).toEqual({
      usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
      script: "npm run typecheck",
      onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
      params: ["FILE"],
    });
  });

  it("writes script edits and keeps usedAs and params", () => {
    const { onChange } = renderEditor();
    expand("typecheck");
    fireEvent.click(screen.getByText("edit script"));
    expect(lastValue(onChange).typecheck).toEqual({
      ...typecheck,
      script: "edited",
    });
  });

  it("shows a description on the row and edits it, removing it when cleared", () => {
    const { onChange, rerender } = renderEditor({
      value: { ...value, gate: { ...gate, description: "Needs x" } },
    });
    expect(
      screen.getByTestId("condition-presets-gate-description-text").textContent
    ).toBe("Needs x");
    expect(
      screen.queryByTestId("condition-presets-committed-description-text")
    ).toBeNull();
    expand("committed");
    const input = screen.getByLabelText("Description");
    fireEvent.change(input, { target: { value: "  Checks the tree " } });
    fireEvent.blur(input);
    expect(lastValue(onChange).committed).toEqual({
      ...committed,
      description: "Checks the tree",
    });
    rerender(
      <ConditionPresetsEditor
        value={{ ...value, committed: lastValue(onChange).committed }}
        onChange={onChange}
      />
    );
    const filled = screen.getByLabelText("Description");
    fireEvent.change(filled, { target: { value: " " } });
    fireEvent.blur(filled);
    expect(lastValue(onChange).committed).toEqual(committed);
  });

  it("shows a read-only row's description without letting it change", () => {
    renderEditor({
      value: { committed: { ...committed, description: "Built in" } },
      readOnly: ["committed"],
    });
    expand("committed");
    expect(screen.getByLabelText("Description")).toHaveAttribute("readonly");
  });

  it("requires onFail on an any preset even when the editor clears it", () => {
    const { onChange } = renderEditor();
    expand("typecheck");
    fireEvent.click(screen.getByText("clear on fail"));
    expect(lastValue(onChange).typecheck.onFail).toBe(
      CONDITION_ACTIONS.STOP_WORKFLOW
    );
  });

  describe("params", () => {
    function addParam(text: string): void {
      fireEvent.change(screen.getByLabelText("Add param to typecheck"), {
        target: { value: text },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
    }

    it("adds a valid param", () => {
      const { onChange } = renderEditor();
      expand("typecheck");
      addParam("BUG_FILE");
      expect(lastValue(onChange).typecheck.params).toEqual([
        "FILE",
        "BUG_FILE",
      ]);
    });

    it("rejects an invalid, duplicate or env-colliding param", () => {
      const { onChange } = renderEditor({
        value: { typecheck: { ...typecheck, env: { HOME2: "x" } } },
      });
      expand("typecheck");
      addParam("1BAD");
      expect(screen.getByRole("alert").textContent).toContain("Use letters");
      addParam("FILE");
      expect(screen.getByRole("alert").textContent).toContain("already");
      addParam("HOME2");
      expect(screen.getByRole("alert").textContent).toContain("env");
      expect(onChange).not.toHaveBeenCalled();
    });

    it("removes a param and drops an empty params list", () => {
      const { onChange } = renderEditor();
      expand("typecheck");
      fireEvent.click(screen.getByLabelText("Remove param FILE"));
      expect("params" in lastValue(onChange).typecheck).toBe(false);
    });
  });

  describe("add, delete and rename", () => {
    function addPreset(name: string): void {
      fireEvent.change(screen.getByLabelText("New preset name"), {
        target: { value: name },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
    }

    it("adds a blank end-condition preset and opens it", () => {
      const { onChange } = renderEditor();
      addPreset("lint");
      expect(Object.keys(lastValue(onChange))).toEqual([
        "committed",
        "gate",
        "typecheck",
        "lint",
      ]);
      expect(lastValue(onChange).lint).toEqual({
        usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
        script: "",
      });
    });

    it("rejects a name that is empty, malformed or taken", () => {
      const { onChange } = renderEditor();
      addPreset("");
      expect(screen.getByText("Enter a preset name.")).toBeTruthy();
      addPreset("1lint");
      expect(screen.getByText(/starting with a letter/)).toBeTruthy();
      addPreset("gate");
      expect(screen.getByText(/already exists/)).toBeTruthy();
      expect(onChange).not.toHaveBeenCalled();
    });

    it("deletes a preset even when it is used", () => {
      const { onChange } = renderEditor({ useCounts: { gate: 3 } });
      fireEvent.click(screen.getByLabelText("Delete preset gate"));
      expect(Object.keys(lastValue(onChange))).toEqual([
        "committed",
        "typecheck",
      ]);
    });

    it("renames an unused preset, keeping order", () => {
      const { onChange } = renderEditor();
      expand("gate");
      const input = screen.getByLabelText("Name") as HTMLInputElement;
      fireEvent.change(input, { target: { value: "cleanTree" } });
      fireEvent.blur(input);
      expect(Object.keys(lastValue(onChange))).toEqual([
        "committed",
        "cleanTree",
        "typecheck",
      ]);
      expect(lastValue(onChange).cleanTree).toEqual(gate);
    });

    it("rejects a rename to a taken or malformed name", () => {
      const { onChange } = renderEditor();
      expand("gate");
      const input = screen.getByLabelText("Name") as HTMLInputElement;
      fireEvent.change(input, { target: { value: "committed" } });
      fireEvent.blur(input);
      expect(screen.getByText(/already exists/)).toBeTruthy();
      fireEvent.change(input, { target: { value: "bad name" } });
      fireEvent.blur(input);
      expect(screen.getByText(/starting with a letter/)).toBeTruthy();
      expect(onChange).not.toHaveBeenCalled();
    });

    it("makes the name read-only with a tooltip while the preset is used", () => {
      renderEditor({ useCounts: { gate: 2 } });
      expand("gate");
      const input = screen.getByLabelText("Name") as HTMLInputElement;
      expect(input.readOnly).toBe(true);
      expect(input.title).toContain("Used by 2 steps");
    });
  });

  describe("read only", () => {
    it("hides add and delete and offers Duplicate", () => {
      const { onChange } = renderEditor({ readOnly: true });
      expect(screen.queryByLabelText("New preset name")).toBeNull();
      expect(screen.queryByLabelText("Delete preset gate")).toBeNull();
      fireEvent.click(screen.getByLabelText("Duplicate preset gate"));
      const next = lastValue(onChange);
      expect(Object.keys(next)).toEqual([
        "committed",
        "gate",
        "typecheck",
        "gateCopy",
      ]);
      expect(next.gateCopy).toEqual(gate);
      expect(next.gateCopy).not.toBe(gate);
    });

    it("picks a free name for a second copy", () => {
      const { onChange } = renderEditor({
        readOnly: true,
        value: { gate, gateCopy: gate },
      });
      fireEvent.click(screen.getByLabelText("Duplicate preset gate"));
      expect(Object.keys(lastValue(onChange))).toContain("gateCopy2");
    });

    it("disables editing of the expanded row", () => {
      renderEditor({ readOnly: true, expandedName: "typecheck" });
      expect((screen.getByLabelText("Name") as HTMLInputElement).readOnly).toBe(
        true
      );
      expect(screen.queryByLabelText("Add param to typecheck")).toBeNull();
    });

    it("can make only some rows read-only", () => {
      renderEditor({ readOnly: ["committed"] });
      expect(screen.getByLabelText("Duplicate preset committed")).toBeTruthy();
      expect(screen.getByLabelText("Delete preset gate")).toBeTruthy();
      expect(screen.queryByLabelText("Delete preset committed")).toBeNull();
      expect(screen.getByLabelText("New preset name")).toBeTruthy();
    });
  });
});

describe("ConditionPresetsEditor use counts", () => {
  it("omits the use-count chip when no counts are given", () => {
    renderEditor();
    const row = screen.getByTestId("condition-presets-row-committed");
    expect(row.textContent).not.toContain("unused");
    expect(row.textContent).not.toContain("use");
  });
});

describe("ConditionPresetsEditor wide layout", () => {
  it("keeps the accordion when narrow", () => {
    renderEditor({ narrow: true });
    expect(screen.queryByTestId("condition-presets-wide-layout")).toBeNull();
    expect(screen.queryByTestId("script-editor")).toBeNull();
  });

  it("shows the selected row's editor beside the list when wide", () => {
    renderEditor({ narrow: false });
    expect(screen.getByTestId("condition-presets-wide-layout")).toBeTruthy();
    // The first row is selected until another is picked.
    const editor = screen.getByTestId("condition-presets-editor");
    expect(
      editor.querySelector("#condition-presets-committed-name")
    ).toBeTruthy();
    expect(screen.getAllByTestId("script-editor")).toHaveLength(1);

    expand("gate");
    expect(editor.querySelector("#condition-presets-gate-name")).toBeTruthy();
    expect(
      editor.querySelector("#condition-presets-committed-name")
    ).toBeNull();
    expect(screen.getAllByTestId("script-editor")).toHaveLength(1);
    expect(
      screen
        .getByRole("button", { name: "gate preset" })
        .getAttribute("aria-current")
    ).toBe("true");
  });

  it("selects an added preset and honours expandedName", () => {
    const { onChange, rerender } = renderEditor({
      narrow: false,
      expandedName: "typecheck",
    });
    expect(
      screen
        .getByTestId("condition-presets-editor")
        .querySelector("#condition-presets-typecheck-name")
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("New preset name"), {
      target: { value: "fresh" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
    const next = lastValue(onChange);
    expect(Object.keys(next)).toContain("fresh");
    rerender(
      <ConditionPresetsEditor value={next} onChange={onChange} narrow={false} />
    );
    expect(
      screen
        .getByTestId("condition-presets-editor")
        .querySelector("#condition-presets-fresh-name")
    ).toBeTruthy();
  });
});
