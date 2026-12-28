import { describe, expect, it } from "vitest";
import { resolveDocumentRelativePath } from "@utils/documentRelativePath";

describe("resolveDocumentRelativePath", () => {
  it.each([
    ["../backlog/PLAN.md", "dev/reference/NOTES.md", "dev/backlog/PLAN.md"],
    ["./b.md", "docs/a.md", "docs/b.md"],
    ["b.md", "docs/a.md", "docs/b.md"],
    ["b.md", "a.md", "b.md"],
    ["..\\b.md", "docs\\guide\\a.md", "docs/b.md"],
    // Outside the workspace: the opener decides.
    ["../../b.md", "docs/a.md", "../b.md"],
    // A document outside the workspace has an absolute path.
    ["../b.md", "/home/me/notes/a.md", "/home/me/b.md"],
    ["../../../b.md", "/notes/a.md", "/b.md"],
    ["../b.md", "C:/notes/x/a.md", "C:/notes/b.md"],
    ["../b.md", "//host/share/x/a.md", "//host/share/b.md"],
    // Absolute targets don't depend on the document.
    ["/etc/b.md", "docs/a.md", "/etc/b.md"],
    ["C:\\b.md", "docs/a.md", "C:\\b.md"],
  ])("resolves %s in %s", (path, documentPath, expected) => {
    expect(resolveDocumentRelativePath(path, documentPath)).toBe(expected);
  });
});
