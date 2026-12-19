import { beforeEach, describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { FooterQuickPicker } from "@components/editor/FooterQuickPicker";
import { useUiStore } from "@store/uiStore";
import {
  PICKER_SHORTCUT_TARGETS,
  QUICK_PICKER_TARGETS,
} from "@root/types/DashboardConstants";

describe("FooterQuickPicker", () => {
  it("names the trigger while retaining its title tooltip", () => {
    render(
      <FooterQuickPicker
        isNarrow={true}
        showLabel={false}
        icon={<span>i</span>}
        valueLabel="Value"
        isOverride={false}
        isOpen={false}
        onToggle={vi.fn()}
        onClose={vi.fn()}
        title="Model override"
      >
        <div>Picker content</div>
      </FooterQuickPicker>
    );

    const trigger = screen.getByRole("button", { name: "Model override" });
    expect(trigger).toHaveAttribute("title", "Model override");
  });

  it("renders the popup heading above the inline picker content", async () => {
    render(
      <FooterQuickPicker
        isNarrow={false}
        showLabel={true}
        icon={<span>i</span>}
        valueLabel="Value"
        isOverride={false}
        isOpen={true}
        onToggle={vi.fn()}
        onClose={vi.fn()}
        title="Picker"
        heading="Harness"
      >
        <div>Picker content</div>
      </FooterQuickPicker>
    );

    expect(screen.getByText("Harness")).toBeInTheDocument();
    expect(screen.getByText("Picker content")).toBeInTheDocument();
  });
});

describe("FooterQuickPicker — target scope", () => {
  function renderWithTarget(props: {
    onTargetChange?: (target: string) => void;
    notice?: React.ReactNode;
  }) {
    render(
      <FooterQuickPicker
        isNarrow={false}
        showLabel={true}
        icon={<span>i</span>}
        valueLabel="Value"
        isOverride={false}
        isOpen={true}
        onToggle={vi.fn()}
        onClose={vi.fn()}
        title="Picker"
        heading="Harness"
        target={QUICK_PICKER_TARGETS.WORKFLOW}
        {...props}
      >
        <div>Picker content</div>
      </FooterQuickPicker>
    );
  }

  it("renders a Prompt/Workflow switch beside the heading and reports a flip", () => {
    const onTargetChange = vi.fn();
    renderWithTarget({ onTargetChange });

    const scope = screen.getByRole("group", { name: "Harness scope" });
    expect(screen.getByRole("button", { name: "Workflow" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(scope).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Prompt" }));
    expect(onTargetChange).toHaveBeenCalledWith(QUICK_PICKER_TARGETS.PROMPT);
  });

  it("wraps a notice at the popup's width instead of widening the popup", () => {
    renderWithTarget({ notice: "A long one-time hint about the scope." });
    // Zero width with a full min-width keeps the text out of the popup's
    // shrink-to-fit measurement, so it wraps instead of forcing one line.
    expect(screen.getByRole("note")).toHaveClass("w-0", "min-w-full");
  });

  it("shows a fixed scope label when the target cannot change", () => {
    renderWithTarget({});
    expect(screen.queryByRole("group", { name: "Harness scope" })).toBeNull();
    expect(screen.getByText("Workflow")).toBeInTheDocument();
  });
});

describe("FooterQuickPicker — picker shortcut", () => {
  beforeEach(() => {
    useUiStore.setState({ pickerShortcutRequest: null });
  });

  function renderPicker(props: { isOpen: boolean; disabled?: boolean }) {
    const onToggle = vi.fn();
    render(
      <FooterQuickPicker
        isNarrow={false}
        showLabel={true}
        icon={<span>i</span>}
        valueLabel="Value"
        isOverride={false}
        onToggle={onToggle}
        onClose={vi.fn()}
        title="Model override"
        shortcutTarget={PICKER_SHORTCUT_TARGETS.STEP_MODEL}
        {...props}
      >
        <div>Picker content</div>
      </FooterQuickPicker>
    );
    return onToggle;
  }

  function press() {
    act(() => {
      useUiStore
        .getState()
        .requestPickerShortcut(PICKER_SHORTCUT_TARGETS.STEP_MODEL, {
          mobile: false,
        });
    });
  }

  it("opens on its shortcut and leaves the request for the list inside", () => {
    const onToggle = renderPicker({ isOpen: false });

    press();

    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().pickerShortcutRequest).not.toBeNull();
  });

  it("does not toggle an already-open popup closed", () => {
    const onToggle = renderPicker({ isOpen: true });

    press();

    expect(onToggle).not.toHaveBeenCalled();
  });

  it("swallows the request while disabled", () => {
    const onToggle = renderPicker({ isOpen: false, disabled: true });

    press();

    expect(onToggle).not.toHaveBeenCalled();
    expect(useUiStore.getState().pickerShortcutRequest).toBeNull();
  });

  it("names the shortcut in the trigger tooltip", () => {
    renderPicker({ isOpen: false });

    expect(
      screen.getByRole("button", { name: "Model override" })
    ).toHaveAttribute("title", "Model override\n\nShortcut: Alt+Shift+M");
  });
});
