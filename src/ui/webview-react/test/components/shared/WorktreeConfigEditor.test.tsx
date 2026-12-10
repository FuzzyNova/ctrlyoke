import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LISTBOX_OPTION_VALUE_ATTRIBUTE } from "@hooks/useListboxKeyboardNavigation";
import userEvent from "@testing-library/user-event";
import {
  WORKTREE_CONFIG_CHANGES,
  WorktreeConfigEditor,
  type WorktreeConfigEditorProps,
} from "@components/shared/WorktreeConfigEditor";
import type { WorktreePresets } from "@root/types/CtrlYokeTypes";
import { BUILT_IN_WORKTREE_PRESETS } from "@root/types/BuiltInWorktreePresets";
import {
  INLINE_SUB_WORKFLOW_WORKTREE_SELECTION_OPTIONS_META,
  WORKTREE_SELECTION_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";

const ROOT_OPTIONS = toSelectOptions(
  WORKTREE_SELECTION_OPTIONS_META,
  "worktree"
);
const INLINE_OPTIONS = toSelectOptions(
  INLINE_SUB_WORKFLOW_WORKTREE_SELECTION_OPTIONS_META,
  "worktree"
);

const PRESETS: WorktreePresets = {
  lane: { mode: "managed", merge: true, setup: "npm ci" },
  docs: { mode: "named", branch: "agent/docs", base: "main" },
};

function renderEditor(props: Partial<WorktreeConfigEditorProps> = {}) {
  const onChange = vi.fn();
  const utils = render(
    <WorktreeConfigEditor
      idPrefix="t"
      label="Worktree"
      value={false}
      options={ROOT_OPTIONS}
      seedDefaults={undefined}
      onChange={onChange}
      {...props}
    />
  );
  return { onChange, ...utils };
}

function optionRows(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      `[${LISTBOX_OPTION_VALUE_ATTRIBUTE}]`
    )
  );
}

function optionLabels(): string[] {
  return optionRows().map(
    (row) => row.querySelector(".truncate")?.textContent ?? ""
  );
}

function pick(value: string): void {
  fireEvent.click(
    optionRows()
      .find(
        (row) => row.getAttribute(LISTBOX_OPTION_VALUE_ATTRIBUTE) === value
      )!
      .querySelector("button")!
  );
}

describe("WorktreeConfigEditor presets", () => {
  it("lists presets between None and Managed/Named", async () => {
    const user = userEvent.setup();
    renderEditor({ presets: PRESETS });
    await user.click(screen.getByRole("button", { name: /^Worktree/ }));
    const labels = optionLabels();
    const idx = (text: string) => labels.findIndex((l) => l.startsWith(text));
    expect(idx("None")).toBeLessThan(idx("lane"));
    expect(idx("lane")).toBeLessThan(idx("docs"));
    expect(idx("docs")).toBeLessThan(idx("Managed"));
    expect(idx("Managed")).toBeLessThan(idx("Named"));
  });

  it("writes a reference when a preset is selected", async () => {
    const user = userEvent.setup();
    const { onChange } = renderEditor({ presets: PRESETS });
    await user.click(screen.getByRole("button", { name: /^Worktree/ }));
    pick("preset:lane");
    expect(onChange).toHaveBeenCalledWith(
      { use: "lane" },
      WORKTREE_CONFIG_CHANGES.MODE
    );
  });

  it("summarizes a managed preset", () => {
    renderEditor({ presets: PRESETS, value: { use: "lane" } });
    const summary = screen.getByTestId("t-preset-summary");
    expect(summary).toHaveTextContent("Managed");
    expect(summary).toHaveTextContent("npm ci");
    expect(summary).toHaveTextContent("Merge: Yes");
    expect(summary).toHaveTextContent("Keep: No");
    expect(screen.queryByLabelText("Worktree setup")).toBeNull();
  });

  it("summarizes a named preset with its branch", () => {
    renderEditor({ presets: PRESETS, value: { use: "docs" } });
    const summary = screen.getByTestId("t-preset-summary");
    expect(summary).toHaveTextContent("Named");
    expect(summary).toHaveTextContent("agent/docs");
    expect(summary).toHaveTextContent("main");
  });

  it("Customize copies the resolved preset as a mode change", async () => {
    const user = userEvent.setup();
    const { onChange } = renderEditor({
      presets: PRESETS,
      value: { use: "lane" },
    });
    await user.click(screen.getByRole("button", { name: /Customize/ }));
    expect(onChange).toHaveBeenCalledWith(
      PRESETS.lane,
      WORKTREE_CONFIG_CHANGES.MODE
    );
    expect(onChange.mock.calls[0][0]).not.toBe(PRESETS.lane);
  });

  it("Edit preset reports the name, with a note", async () => {
    const user = userEvent.setup();
    const onEditPreset = vi.fn();
    renderEditor({ presets: PRESETS, value: { use: "docs" }, onEditPreset });
    expect(screen.getByText(/applies to everything that uses it/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Edit preset/ }));
    expect(onEditPreset).toHaveBeenCalledWith("docs");
  });

  it("hides Edit preset without a callback", () => {
    renderEditor({ presets: PRESETS, value: { use: "docs" } });
    expect(screen.queryByRole("button", { name: /Edit preset/ })).toBeNull();
  });

  it("keeps a dangling reference with a warning and no Customize", () => {
    const { onChange } = renderEditor({
      presets: PRESETS,
      value: { use: "ghost" },
    });
    expect(
      screen.getByText("Preset 'ghost' isn't defined in this workflow")
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Worktree/ })).toHaveTextContent(
      "ghost"
    );
    expect(screen.queryByRole("button", { name: /Customize/ })).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("lists a disabled No presets entry for an empty catalog", async () => {
    const user = userEvent.setup();
    renderEditor({ presets: {} });
    expect(screen.queryByText("No presets")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Worktree/ }));
    const labels = optionLabels();
    const at = labels.indexOf("No presets");
    expect(at).toBeGreaterThan(labels.findIndex((l) => l.startsWith("None")));
    expect(at).toBeLessThan(labels.findIndex((l) => l.startsWith("Managed")));
    expect(optionRows()[at]!.querySelector("button")).toBeDisabled();
    expect(
      screen.getByText("This workflow has no worktree presets")
    ).toBeInTheDocument();
  });

  it("lists library and built-in presets the workflow lacks, with their source", async () => {
    const user = userEvent.setup();
    const { onChange } = renderEditor({
      presets: { lane: PRESETS.lane! },
      library: {
        lane: { mode: "named", branch: "shadowed" },
        fromLib: { mode: "named", branch: "lib/x" },
        // The library prop is the `settingsWorktreeLibrary` merge, so an
        // unreplaced built-in is the built-in object itself.
        isolated: BUILT_IN_WORKTREE_PRESETS.isolated!,
      },
    });
    await user.click(screen.getByRole("button", { name: /^Worktree/ }));
    const labels = optionLabels();
    const at = (name: string) => labels.findIndex((l) => l.startsWith(name));
    expect(at("lane")).toBeGreaterThan(-1);
    expect(at("fromLib")).toBeGreaterThan(at("lane"));
    expect(labels.filter((l) => l.startsWith("lane"))).toHaveLength(1);
    expect(optionRows()[at("lane")]).not.toHaveTextContent("From your library");
    expect(optionRows()[at("fromLib")]).toHaveTextContent(
      "From your library · Named: lib/x"
    );
    expect(optionRows()[at("isolated")]).toHaveTextContent("Built-in");
    fireEvent.click(optionRows()[at("fromLib")]!.querySelector("button")!);
    expect(onChange).toHaveBeenCalledWith(
      { use: "fromLib" },
      WORKTREE_CONFIG_CHANGES.MODE
    );
  });

  it("offers no library entries without a library, and shows a picked one once", async () => {
    const user = userEvent.setup();
    renderEditor({ presets: PRESETS });
    await user.click(screen.getByRole("button", { name: /^Worktree/ }));
    expect(optionLabels().some((l) => l.startsWith("fromLib"))).toBe(false);
    cleanup();
    renderEditor({
      presets: {},
      library: { fromLib: { mode: "managed" } },
      value: { use: "fromLib" },
    });
    expect(
      screen.getByText(
        "Preset 'fromLib' isn't defined in this workflow. Choose it again to copy it back in"
      )
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Worktree/ }));
    expect(optionLabels().filter((l) => l.startsWith("fromLib"))).toHaveLength(
      1
    );
  });

  it("lists no No presets entry when no catalog is offered", async () => {
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole("button", { name: /^Worktree/ }));
    expect(optionLabels()).not.toContain("No presets");
  });

  it("shows the caller's Set as default for a reference too", () => {
    // The caller decides: the panel offers it only when settings know the
    // preset by that name with identical content.
    renderEditor({
      presets: PRESETS,
      value: { use: "lane" },
      setAsDefaultButton: <button type="button">Set as default</button>,
    });
    expect(screen.getByText("Set as default")).toBeTruthy();
  });

  it("labels the inherit entry from inheritLabel", () => {
    renderEditor({
      options: INLINE_OPTIONS,
      value: undefined,
      presets: PRESETS,
      inheritLabel: "Inherit (isolated)",
    });
    expect(screen.getByRole("button", { name: /^Worktree/ })).toHaveTextContent(
      "Inherit (isolated)"
    );
  });

  it("without presets behaves as before", async () => {
    const user = userEvent.setup();
    const { onChange } = renderEditor({ value: { mode: "managed" } });
    expect(screen.queryByText("No worktree presets")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Worktree/ }));
    expect(optionLabels().some((l) => l.startsWith("lane"))).toBe(false);
    pick("none");
    expect(onChange).toHaveBeenCalledWith(false, WORKTREE_CONFIG_CHANGES.MODE);
  });

  it("a reference without a catalog does not crash or read as None", () => {
    renderEditor({ value: { use: "lane" } });
    expect(screen.getByRole("button", { name: /^Worktree/ })).toHaveTextContent(
      "lane"
    );
  });
});
