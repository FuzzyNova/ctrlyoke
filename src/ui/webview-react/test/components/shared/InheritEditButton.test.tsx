import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CustomSelect,
  type SelectOption,
} from "@components/shared/CustomSelect";
import { SkillsSelect } from "@components/shared/SkillsSelect";
import { HarnessDropdown } from "@components/shared/HarnessDropdown";
import {
  EDIT_WORKFLOW_VALUE_TITLE,
  InheritEditButton,
  SHOW_WORKFLOW_VALUE_TITLE,
} from "@components/shared/InheritEditButton";
import {
  HARNESS_IDS,
  INHERIT_DEFAULT_OPTION,
} from "@root/types/DashboardConstants";

const OPTIONS: SelectOption[] = [
  { value: INHERIT_DEFAULT_OPTION, label: "Inherit (Opus)" },
  { value: "a", label: "Option A" },
  { value: "b", label: "Option B" },
];

const PENCIL = { name: EDIT_WORKFLOW_VALUE_TITLE };

describe("InheritEditButton", () => {
  it("names the two tooltip states", () => {
    expect(EDIT_WORKFLOW_VALUE_TITLE).toBe("Edit workflow value");
    expect(SHOW_WORKFLOW_VALUE_TITLE).toBe("Show workflow value");
  });

  it("uses its title as tooltip and accessible name", () => {
    render(
      <InheritEditButton onClick={vi.fn()} title={SHOW_WORKFLOW_VALUE_TITLE} />
    );
    const button = screen.getByRole("button", {
      name: SHOW_WORKFLOW_VALUE_TITLE,
    });
    expect(button).toHaveAttribute("title", SHOW_WORKFLOW_VALUE_TITLE);
    // Always visible: no hover-only opacity.
    expect(button.className).not.toContain("opacity-0");
  });

  it("does not let the click reach an enclosing row", async () => {
    const user = userEvent.setup();
    const onRow = vi.fn();
    const onClick = vi.fn();
    render(
      <div role="presentation" onClick={onRow}>
        <InheritEditButton onClick={onClick} />
      </div>
    );
    await user.click(screen.getByRole("button", PENCIL));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onRow).not.toHaveBeenCalled();
  });
});

describe("CustomSelect — onEditInherited", () => {
  it("renders no pencil without the prop", async () => {
    const user = userEvent.setup();
    render(
      <CustomSelect
        triggerAriaLabel="Model"
        value="a"
        onChange={vi.fn()}
        options={OPTIONS}
      />
    );
    await user.click(screen.getByRole("button", { name: "Model" }));
    expect(screen.queryByRole("button", PENCIL)).toBeNull();
  });

  it("renders exactly one pencil, on the Inherit row only", async () => {
    const user = userEvent.setup();
    render(
      <CustomSelect
        triggerAriaLabel="Model"
        value="a"
        onChange={vi.fn()}
        options={OPTIONS}
        onEditInherited={vi.fn()}
      />
    );
    await user.click(screen.getByRole("button", { name: "Model" }));
    const pencils = screen.getAllByRole("button", PENCIL);
    expect(pencils).toHaveLength(1);
    const row = pencils[0].parentElement as HTMLElement;
    expect(row).toHaveTextContent("Inherit (Opus)");
  });

  it("calls the handler and closes the list without selecting Inherit", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onEditInherited = vi.fn();
    render(
      <CustomSelect
        triggerAriaLabel="Model"
        value="a"
        onChange={onChange}
        options={OPTIONS}
        onEditInherited={onEditInherited}
      />
    );
    const trigger = screen.getByRole("button", { name: "Model" });
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", PENCIL));

    expect(onEditInherited).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("uses a custom tooltip", async () => {
    const user = userEvent.setup();
    render(
      <CustomSelect
        triggerAriaLabel="Model"
        value="a"
        onChange={vi.fn()}
        options={OPTIONS}
        onEditInherited={vi.fn()}
        editInheritedTitle={SHOW_WORKFLOW_VALUE_TITLE}
      />
    );
    await user.click(screen.getByRole("button", { name: "Model" }));
    expect(
      screen.getByRole("button", { name: SHOW_WORKFLOW_VALUE_TITLE })
    ).toBeInTheDocument();
  });

  it("asks the host popup to close in inline mode", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onEditInherited = vi.fn();
    const onRequestClose = vi.fn();
    render(
      <CustomSelect
        inline
        value="a"
        onChange={onChange}
        options={OPTIONS}
        onEditInherited={onEditInherited}
        onRequestClose={onRequestClose}
      />
    );
    await user.click(screen.getByRole("button", PENCIL));
    expect(onRequestClose).toHaveBeenCalledTimes(1);
    expect(onEditInherited).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("activates from the keyboard with Enter and Space, not the highlighted row", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onEditInherited = vi.fn();
    render(
      <CustomSelect
        inline
        value="a"
        onChange={onChange}
        options={OPTIONS}
        onEditInherited={onEditInherited}
        onRequestClose={vi.fn()}
      />
    );
    const pencil = screen.getByRole("button", PENCIL);
    expect(pencil).not.toHaveAttribute("tabindex", "-1");

    pencil.focus();
    await user.keyboard("{Enter}");
    expect(onEditInherited).toHaveBeenCalledTimes(1);
    await user.keyboard(" ");
    expect(onEditInherited).toHaveBeenCalledTimes(2);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("SkillsSelect — onEditInherited", () => {
  const SKILLS = [{ name: "lint" }];

  it("renders no pencil without the prop", async () => {
    const user = userEvent.setup();
    render(
      <SkillsSelect
        value={undefined}
        onChange={vi.fn()}
        availableSkills={SKILLS}
      />
    );
    await user.click(screen.getByRole("button", { name: /^Skills/ }));
    expect(screen.queryByRole("button", PENCIL)).toBeNull();
  });

  it("renders one pencil on the Inherit row and closes without selecting", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onEditInherited = vi.fn();
    render(
      <SkillsSelect
        value={["lint"]}
        onChange={onChange}
        availableSkills={SKILLS}
        defaultLabel="Inherit (none)"
        onEditInherited={onEditInherited}
      />
    );
    const trigger = screen.getByRole("button", { name: /^Skills/ });
    await user.click(trigger);
    const pencils = screen.getAllByRole("button", PENCIL);
    expect(pencils).toHaveLength(1);
    expect(pencils[0].parentElement).toHaveTextContent("Inherit (none)");

    await user.click(pencils[0]);

    expect(onEditInherited).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("asks the host popup to close in inline mode", async () => {
    const user = userEvent.setup();
    const onRequestClose = vi.fn();
    const onEditInherited = vi.fn();
    render(
      <SkillsSelect
        inline
        value={undefined}
        onChange={vi.fn()}
        availableSkills={SKILLS}
        onEditInherited={onEditInherited}
        onRequestClose={onRequestClose}
      />
    );
    await user.click(screen.getByRole("button", PENCIL));
    expect(onRequestClose).toHaveBeenCalledTimes(1);
    expect(onEditInherited).toHaveBeenCalledTimes(1);
  });

  it("activates from the keyboard", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onEditInherited = vi.fn();
    render(
      <SkillsSelect
        inline
        value={undefined}
        onChange={onChange}
        availableSkills={SKILLS}
        onEditInherited={onEditInherited}
      />
    );
    screen.getByRole("button", PENCIL).focus();
    await user.keyboard("{Enter}");
    expect(onEditInherited).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("HarnessDropdown — onEditInherited", () => {
  it("renders no pencil without the prop", async () => {
    const user = userEvent.setup();
    render(
      <HarnessDropdown
        triggerAriaLabel="Harness"
        value={INHERIT_DEFAULT_OPTION}
        onChange={vi.fn()}
        showDefault
        showStatus={false}
      />
    );
    await user.click(screen.getByRole("button", { name: /^Harness/ }));
    expect(screen.queryByRole("button", PENCIL)).toBeNull();
  });

  it("renders no pencil when there is no Inherit row", async () => {
    const user = userEvent.setup();
    render(
      <HarnessDropdown
        triggerAriaLabel="Harness"
        value={HARNESS_IDS.CLAUDE_CLI}
        onChange={vi.fn()}
        showStatus={false}
        onEditInherited={vi.fn()}
      />
    );
    await user.click(screen.getByRole("button", { name: /^Harness/ }));
    expect(screen.queryByRole("button", PENCIL)).toBeNull();
  });

  it("renders one pencil on the Inherit row and closes without selecting", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onEditInherited = vi.fn();
    render(
      <HarnessDropdown
        triggerAriaLabel="Harness"
        value={HARNESS_IDS.CLAUDE_CLI}
        onChange={onChange}
        showDefault
        defaultHarnessId={HARNESS_IDS.CODEX_CLI}
        showStatus={false}
        onEditInherited={onEditInherited}
      />
    );
    const trigger = screen.getByRole("button", { name: /^Harness/ });
    await user.click(trigger);
    const pencils = screen.getAllByRole("button", PENCIL);
    expect(pencils).toHaveLength(1);
    expect(pencils[0].parentElement).toHaveTextContent("Inherit (");

    await user.click(pencils[0]);

    expect(onEditInherited).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("asks the host popup to close in inline mode and works from the keyboard", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onEditInherited = vi.fn();
    const onRequestClose = vi.fn();
    render(
      <HarnessDropdown
        inline
        value={HARNESS_IDS.CLAUDE_CLI}
        onChange={onChange}
        showDefault
        showStatus={false}
        onEditInherited={onEditInherited}
        onRequestClose={onRequestClose}
      />
    );
    screen.getByRole("button", PENCIL).focus();
    await user.keyboard("{Enter}");
    expect(onEditInherited).toHaveBeenCalledTimes(1);
    expect(onRequestClose).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });
});
