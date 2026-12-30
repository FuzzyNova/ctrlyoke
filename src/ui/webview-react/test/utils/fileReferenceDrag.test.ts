import { describe, expect, it } from "vitest";
import { fileReferenceForDrag } from "@utils/fileReferenceDrag";

describe("fileReferenceForDrag", () => {
  it.each([
    ["src/file.ts", undefined, "@src/file.ts"],
    ["/work/app/src/file.ts", "/work/app", "@src/file.ts"],
    ["/outside/file.ts", "/work/app", "@/outside/file.ts"],
    ["src/file.ts:42", undefined, "@src/file.ts"],
    ["src/my file.ts", undefined, '@"src/my file.ts"'],
    ["C:\\work\\app\\src\\file.ts", "C:/work/app", "@src/file.ts"],
    ["/work/app/src/has space.ts", "/work/app", '@"src/has space.ts"'],
    ["src/folder/", undefined, "@src/folder/"],
    ["/work/app", "/work/app", null],
    ["", "/work/app", null],
    ["#selection:src/file.ts:3-8", "/work/app", "#selection:src/file.ts:3-8"],
    ["#sym:src/file.ts:Thing:3-8", "/work/app", "#sym:src/file.ts:Thing:3-8"],
    ["~abcdef", "/work/app", null],
  ])("maps %s", (value, root, expected) => {
    expect(fileReferenceForDrag(value, root)).toBe(expected);
  });
});
