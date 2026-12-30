import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ContextReference } from "@components/output/ContextReference";
import { findAtomicReferences } from "@utils/atomicReferences";
import { FakeDataTransfer } from "../../fixtures/fileDrag";

describe("ContextReference dragging", () => {
  it.each([true, false])("drags file refs in atomic mode %s", (atomic) => {
    const text = "@src/file.ts";
    const [descriptor] = findAtomicReferences(text);
    if (!descriptor) throw new Error("reference missing");
    render(
      <ContextReference
        descriptor={descriptor}
        text={text}
        matches={[]}
        atomicContextReferences={atomic}
      />
    );
    const transfer = new FakeDataTransfer({});
    fireEvent.dragStart(screen.getByRole(atomic ? "button" : "link"), {
      dataTransfer: transfer,
    });
    expect(transfer.getData("application/vnd.ctrlyoke.file-ref")).toBe(
      JSON.stringify([text])
    );
  });

  it("does not drag a git reference", () => {
    const text = "~abcdef";
    const descriptor = {
      from: 0,
      to: text.length,
      icon: "git-commit",
      label: "abcdef",
      title: text,
      attrs: { "data-type": "git", "data-git-ref": "abcdef" },
    };
    render(
      <ContextReference
        descriptor={descriptor}
        text={text}
        matches={[]}
        atomicContextReferences={false}
      />
    );
    expect(screen.getByRole("link")).not.toHaveAttribute("draggable", "true");
  });
});
