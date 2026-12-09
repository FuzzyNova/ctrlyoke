import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorktreePresetsEditor } from "@components/shared/WorktreePresetsEditor";

afterEach(cleanup);

it("shows summaries, warnings and the named editor", () => {
  render(
    <WorktreePresetsEditor
      presets={{
        managed: { mode: "managed", merge: true, setup: "npm ci" },
        one: { mode: "named", branch: "refs/heads/topic" },
        two: { mode: "named", branch: "topic" },
      }}
      worktree="topic"
      useCounts={{ one: 2 }}
      onChange={vi.fn()}
    />
  );
  const row = within(screen.getByTestId("worktree-presets-row-managed"));
  expect(row.getByText("Managed")).toBeTruthy();
  expect(row.getByText("Merges")).toBeTruthy();
  expect(row.getByText("npm ci").className).toContain("truncate");
  const named = within(screen.getByTestId("worktree-presets-row-one"));
  expect(named.getByText("Named")).toBeTruthy();
  expect(named.getByText("refs/heads/topic")).toBeTruthy();
  expect(named.getByText("2 uses")).toBeTruthy();
  expect(named.getByText(/workflow's own worktree/)).toBeTruthy();
  expect(named.getByText(/also used by preset two/)).toBeTruthy();
  fireEvent.click(named.getByRole("button", { name: "one preset" }));
  expect(
    screen.getAllByText(/shares one worktree, even across workflows/)[0]
  ).toBeTruthy();
  expect(screen.getByLabelText("Name")).toHaveProperty("readOnly", true);
  fireEvent.click(screen.getByRole("button", { name: /^Worktree mode/ }));
  expect(screen.getByRole("button", { name: /Managed/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Named/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /None|Inherit/ })).toBeNull();
});

it("adds and deletes presets and rejects reserved names", () => {
  const onChange = vi.fn();
  render(
    <WorktreePresetsEditor
      presets={{ old: { mode: "managed" } }}
      useCounts={{}}
      onChange={onChange}
    />
  );
  const input = screen.getByLabelText("New preset name");
  fireEvent.change(input, { target: { value: "isolated" } });
  fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "new" } });
  fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
  expect(onChange).toHaveBeenCalledWith({
    old: { mode: "managed" },
    new: { mode: "managed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Delete preset old" }));
  expect(onChange).toHaveBeenLastCalledWith({});
});

it("shows the empty state and reveals a requested row", () => {
  const { rerender } = render(
    <WorktreePresetsEditor presets={{}} useCounts={{}} onChange={vi.fn()} />
  );
  expect(screen.getByText(/Orchestrator agents can queue/)).toBeTruthy();
  rerender(
    <WorktreePresetsEditor
      presets={{ x: { mode: "managed" } }}
      useCounts={{}}
      onChange={vi.fn()}
      expandedName="x"
    />
  );
  expect(screen.getByLabelText("Name")).toBeTruthy();
});
