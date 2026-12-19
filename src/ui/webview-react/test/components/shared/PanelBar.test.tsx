import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PanelBar } from "@components/shared/PanelBar";
import { PANEL_SHORTCUT_TARGETS } from "@root/types/DashboardConstants";
import { withPanelShortcutHint } from "@utils/platform";

describe("PanelBar", () => {
  it.each(["horizontal", "vertical"] as const)(
    "expands the %s panel from Space",
    async (orientation) => {
      const user = userEvent.setup();
      const onClick = vi.fn();

      render(
        <PanelBar
          title="Output"
          icon="output"
          orientation={orientation}
          onClick={onClick}
        />
      );

      const button = screen.getByRole("button", { name: "Expand Output" });
      button.focus();
      await user.keyboard(" ");

      expect(onClick).toHaveBeenCalledOnce();
    }
  );
});

describe("PanelBar value icon", () => {
  const settings = {
    title: "Workflow Properties",
    icon: "settings",
    orientation: "vertical",
    onClick: () => {},
  } as const;

  it("renders extraIcon after the primary icon in the vertical bar", () => {
    render(
      <PanelBar {...settings} extraIcon={<span data-testid="value-icon" />} />
    );

    const bar = screen.getByRole("button", {
      name: "Expand Workflow Properties",
    });
    expect(screen.getByTestId("value-icon").previousElementSibling).toHaveClass(
      "codicon-settings"
    );
    expect(bar.lastElementChild).toBe(screen.getByTestId("value-icon"));
  });

  it("uses extraIconLabel as the accessible name and tooltip, with the shortcut hint", () => {
    render(
      <PanelBar
        {...settings}
        shortcutTarget={PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES}
        extraIcon={<span />}
        extraIconLabel="Workflow Properties: Codex"
      />
    );

    expect(
      screen.getByRole("button", { name: "Workflow Properties: Codex" })
    ).toHaveAttribute(
      "title",
      withPanelShortcutHint(
        "Workflow Properties: Codex",
        PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES
      )
    );
  });

  it("uses extraIconLabel as the tooltip when no shortcut is set", () => {
    render(
      <PanelBar {...settings} extraIconLabel="Workflow Properties: Codex" />
    );

    expect(
      screen.getByRole("button", { name: "Workflow Properties: Codex" })
    ).toHaveAttribute("title", "Workflow Properties: Codex");
  });

  it("keeps the Expand labels when the value props are absent", () => {
    render(<PanelBar {...settings} />);

    const bar = screen.getByRole("button", {
      name: "Expand Workflow Properties",
    });
    expect(bar).not.toHaveAttribute("title");
  });

  it("keeps the Expand label and adds only the shortcut hint to its tooltip", () => {
    render(
      <PanelBar
        {...settings}
        shortcutTarget={PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES}
      />
    );

    expect(
      screen.getByRole("button", { name: "Expand Workflow Properties" })
    ).toHaveAttribute(
      "title",
      withPanelShortcutHint(
        "Expand Workflow Properties",
        PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES
      )
    );
  });
});
