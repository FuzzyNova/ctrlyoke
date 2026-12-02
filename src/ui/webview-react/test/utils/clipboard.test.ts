import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isEditableClipboardTarget,
  writeClipboardText,
  writeClipboardTextDeferred,
} from "@utils/clipboard";

describe("clipboard", () => {
  it("recognizes editable targets", () => {
    expect(isEditableClipboardTarget(document.createElement("input"))).toBe(
      true
    );
    expect(isEditableClipboardTarget(document.createElement("div"))).toBe(
      false
    );
  });

  it("writes text through the clipboard API when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await writeClipboardText("copied");
    expect(writeText).toHaveBeenCalledWith("copied");
  });

  describe("writeClipboardTextDeferred", () => {
    class FakeClipboardItem {
      constructor(public readonly items: Record<string, Promise<Blob>>) {}
    }

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    function stubClipboard(write: unknown, writeText = vi.fn()) {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { write, writeText },
      });
      return writeText;
    }

    it("starts the write synchronously, before the text resolves", async () => {
      vi.stubGlobal("ClipboardItem", FakeClipboardItem);
      let received = "";
      const write = vi.fn(async (items: FakeClipboardItem[]) => {
        received = await (await items[0].items["text/plain"]).text();
      });
      stubClipboard(write);
      let resolveText!: (text: string) => void;
      const pending = new Promise<string>((resolve) => {
        resolveText = resolve;
      });

      const result = writeClipboardTextDeferred(pending);
      expect(write).toHaveBeenCalledTimes(1);
      resolveText("late text");

      await expect(result).resolves.toBe(true);
      expect(received).toBe("late text");
    });

    it("awaits the text and uses writeText without ClipboardItem", async () => {
      vi.stubGlobal("ClipboardItem", undefined);
      const write = vi.fn();
      const writeText = stubClipboard(
        write,
        vi.fn().mockResolvedValue(undefined)
      );

      await expect(
        writeClipboardTextDeferred(Promise.resolve("plain"))
      ).resolves.toBe(true);
      expect(write).not.toHaveBeenCalled();
      expect(writeText).toHaveBeenCalledWith("plain");
    });

    it("falls back to writeText once when the write is refused", async () => {
      vi.stubGlobal("ClipboardItem", FakeClipboardItem);
      const write = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
      const writeText = stubClipboard(
        write,
        vi.fn().mockResolvedValue(undefined)
      );

      await expect(
        writeClipboardTextDeferred(Promise.resolve("retry me"))
      ).resolves.toBe(true);
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith("retry me");
    });

    it("resolves false when both writes fail", async () => {
      vi.stubGlobal("ClipboardItem", FakeClipboardItem);
      const write = vi.fn().mockRejectedValue(new Error("denied"));
      stubClipboard(write, vi.fn().mockRejectedValue(new Error("denied")));

      await expect(
        writeClipboardTextDeferred(Promise.resolve("text"))
      ).resolves.toBe(false);
    });

    it.each([null, undefined, ""])(
      "writes nothing for %j text",
      async (empty) => {
        vi.stubGlobal("ClipboardItem", FakeClipboardItem);
        const write = vi.fn(async (items: FakeClipboardItem[]) => {
          await items[0].items["text/plain"];
        });
        const writeText = stubClipboard(write);

        await expect(
          writeClipboardTextDeferred(Promise.resolve(empty))
        ).resolves.toBe(false);
        expect(writeText).not.toHaveBeenCalled();
      }
    );

    it("resolves false when producing the text rejects", async () => {
      vi.stubGlobal("ClipboardItem", undefined);
      const writeText = stubClipboard(vi.fn());

      await expect(
        writeClipboardTextDeferred(Promise.reject(new Error("load failed")))
      ).resolves.toBe(false);
      expect(writeText).not.toHaveBeenCalled();
    });
  });
});
