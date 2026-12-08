import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PresetCatalogEditor } from "@components/shared/PresetCatalogEditor";

afterEach(cleanup);

it("edits a generic catalog and protects used and read-only rows", () => {
  const onChange = vi.fn();
  render(
    <PresetCatalogEditor
      value={{ used: { number: 1 }, locked: { number: 2 } }}
      onChange={onChange}
      useCounts={{ used: 1 }}
      readOnly={["locked"]}
      createPreset={() => ({ number: 0 })}
      renameLockedTitle={(uses) => `${uses} references`}
      idPrefix="generic"
      emptyText="Empty"
      emptyEditorText="Select a preset"
      renderEditor={(_name, preset) => <span>{preset.number}</span>}
    />
  );
  fireEvent.change(screen.getByLabelText("New preset name"), {
    target: { value: "added" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
  expect(onChange).toHaveBeenLastCalledWith({
    used: { number: 1 },
    locked: { number: 2 },
    added: { number: 0 },
  });
  fireEvent.click(screen.getByRole("button", { name: "used preset" }));
  expect(screen.getByLabelText("Name")).toHaveProperty("readOnly", true);
  fireEvent.click(screen.getByRole("button", { name: "Delete preset used" }));
  expect(onChange).toHaveBeenLastCalledWith({ locked: { number: 2 } });
  fireEvent.click(
    screen.getByRole("button", { name: "Duplicate preset locked" })
  );
  expect(onChange).toHaveBeenLastCalledWith({
    used: { number: 1 },
    locked: { number: 2 },
    lockedCopy: { number: 2 },
  });
});

it("offers Duplicate beside Delete on an editable row", () => {
  const onChange = vi.fn();
  render(
    <PresetCatalogEditor
      value={{ mine: { number: 1 } }}
      onChange={onChange}
      createPreset={() => ({ number: 0 })}
      renameLockedTitle={(uses) => `${uses} references`}
      idPrefix="generic"
      emptyText="Empty"
      emptyEditorText="Select a preset"
      renderEditor={(_name, preset) => <span>{preset.number}</span>}
    />
  );
  expect(
    screen.getByRole("button", { name: "Delete preset mine" })
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Duplicate preset mine" })
  );
  expect(onChange).toHaveBeenLastCalledWith({
    mine: { number: 1 },
    mineCopy: { number: 1 },
  });
});

it("confirms referenced renames and deletes with step names", () => {
  const onChange = vi.fn();
  const onRenamePreset = vi.fn();
  render(
    <PresetCatalogEditor
      value={{ mine: { number: 1 } }}
      onChange={onChange}
      onRenamePreset={onRenamePreset}
      references={{ mine: ["Review", "Ship"] }}
      useCounts={{ mine: 2 }}
      createPreset={() => ({ number: 0 })}
      renameLockedTitle={(uses) => `${uses} references`}
      idPrefix="generic"
      emptyText="Empty"
      emptyEditorText="Select a preset"
      renderEditor={(_name, preset) => <span>{preset.number}</span>}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: "mine preset" }));
  const name = screen.getByLabelText("Name");
  fireEvent.change(name, { target: { value: "renamed" } });
  fireEvent.blur(name);
  expect(
    screen.getByText(/Linked steps using 'mine': Review, Ship/)
  ).toBeTruthy();
  expect(onRenamePreset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  expect(onRenamePreset).toHaveBeenCalledWith("mine", "renamed", { number: 1 });
  fireEvent.click(screen.getByRole("button", { name: "Delete preset mine" }));
  expect(
    screen.getByText(/Linked steps using 'mine': Review, Ship/)
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(onChange).toHaveBeenCalledWith({});
});
