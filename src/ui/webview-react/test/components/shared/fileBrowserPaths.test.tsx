import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  renderBreadcrumb,
  toWorkspaceRelative,
  viewerParentPath,
} from "@components/shared/fileBrowserShared";

describe("renderBreadcrumb outside the workspace", () => {
  it("navigates to absolute paths from the trusted folder down", () => {
    const onNavigate = vi.fn();
    render(
      <>
        {renderBreadcrumb(
          "/private/tmp/scratch/a/b",
          "project",
          onNavigate,
          "/private/tmp/scratch"
        )}
      </>
    );

    expect(screen.queryByRole("button", { name: "tmp" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "scratch" }));
    fireEvent.click(screen.getByRole("button", { name: "a" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Go to workspace root" })
    );

    expect(onNavigate.mock.calls).toEqual([
      ["/private/tmp/scratch"],
      ["/private/tmp/scratch/a"],
      [""],
    ]);
  });

  it("keeps a drive root's slash", () => {
    const onNavigate = vi.fn();
    render(<>{renderBreadcrumb("D:/scratch", "project", onNavigate, "D:/")}</>);

    fireEvent.click(screen.getByRole("button", { name: "D:" }));

    expect(onNavigate).toHaveBeenCalledWith("D:/");
  });

  it("offers no external ancestor before the server has named one", () => {
    render(<>{renderBreadcrumb("/tmp/scratch", "project", vi.fn(), null)}</>);

    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});

describe("viewerParentPath", () => {
  it.each([
    ["a.txt", ""],
    ["src/a.ts", "src"],
    ["/a.txt", "/"],
    ["D:/a.txt", "D:/"],
    ["/tmp/a.txt", "/tmp"],
  ])("finds the folder of %s", (path, parent) => {
    expect(viewerParentPath(path)).toBe(parent);
  });
});

describe("toWorkspaceRelative", () => {
  it.each([
    ["/home/me/App/x.png", "/home/me/App", "x.png"],
    ["/home/me/App", "/home/me/App/", ""],
    // Another folder where case matters, so the server has to decide.
    ["/home/me/app/x.png", "/home/me/App", "/home/me/app/x.png"],
    ["C:\\Dev\\app\\x.png", "c:/dev/App", "x.png"],
    ["//Server/Share/x.png", "//server/share", "x.png"],
  ])("maps %s in %s", (path, root, expected) => {
    expect(toWorkspaceRelative(path, root)).toBe(expected);
  });
});
