import { describe, expect, it } from "vitest";
import { toAbsoluteWorkspacePath } from "@utils/workspacePaths";

describe("toAbsoluteWorkspacePath", () => {
  it.each([
    ["src/a.ts", "/home/me/project", "/home/me/project/src/a.ts"],
    ["src/a.ts", "/home/me/project/", "/home/me/project/src/a.ts"],
    ["", "/home/me/project", "/home/me/project"],
    ["src/a.ts", "C:\\work\\project", "C:\\work\\project\\src\\a.ts"],
    ["/tmp/other.ts", "/home/me/project", "/tmp/other.ts"],
  ])("resolves %j in %s to %s", (path, root, expected) => {
    expect(toAbsoluteWorkspacePath(path, root)).toBe(expected);
  });
});
