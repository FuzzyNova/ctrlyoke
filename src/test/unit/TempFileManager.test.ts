import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test, afterEach } from "mocha";
import { TempFileManager } from "../../utils/TempFileManager";
import { MAX_OUTPUT_SNAPSHOT_BYTES } from "../../types/DashboardConstants";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { PATH_CONSTANTS } from "../../utils/ConfigurationUtils";
import { sanitizeFileName } from "../../utils/SafePathSegment";

suite("TempFileManager", () => {
  let workspaceRoot: string;
  let manager: TempFileManager;
  const createdFiles: string[] = [];

  // Use a fresh temp workspace dir for each test to keep things isolated
  function freshManager(): TempFileManager {
    workspaceRoot = makeTempDir("cy-tmp-");
    return new TempFileManager(workspaceRoot);
  }

  afterEach(async () => {
    // Clean up any files we tracked
    for (const f of createdFiles.splice(0)) {
      try {
        await fs.promises.unlink(f);
      } catch {
        // best-effort
      }
    }
    // Clean up workspace dirs
    removeTempDir(workspaceRoot);
  });

  // ──────────────────────────────────────────────────────────────────────────
  suite("getAttachmentsDir", () => {
    test("is the persistent .ctrlyoke/attachments root", () => {
      manager = freshManager();
      assert.strictEqual(
        manager.getAttachmentsDir(),
        path.join(workspaceRoot, ".ctrlyoke", "attachments")
      );
    });
  });

  suite("sanitizeFileName", () => {
    test("keeps only the final cross-platform segment and safe unicode names", () => {
      assert.strictEqual(
        sanitizeFileName("folder\\nested/design notes.pdf"),
        "design notes.pdf"
      );
      assert.strictEqual(sanitizeFileName("../CON.txt"), "_CON.txt");
      assert.strictEqual(sanitizeFileName("nul.tar.gz"), "_nul.tar.gz");
      assert.strictEqual(sanitizeFileName("con .txt"), "_con .txt");
      assert.strictEqual(sanitizeFileName("console.log"), "console.log");
      assert.strictEqual(
        sanitizeFileName(`${"a".repeat(254)} b`),
        "a".repeat(254)
      );
      assert.strictEqual(sanitizeFileName("bad<>:|?*name.  "), "bad______name");
      assert.strictEqual(sanitizeFileName(""), "file");
      const longName = `${"é".repeat(200)}.pdf`;
      const shortened = sanitizeFileName(longName);
      assert.ok(Buffer.byteLength(shortened, "utf8") <= 255);
      assert.ok(shortened.endsWith(".pdf"));
    });
  });

  suite("attachments", () => {
    test("writes named content-addressed attachments and deduplicates by name", async () => {
      manager = freshManager();
      const bytes = Buffer.from("pdf bytes");
      const first = await manager.createAttachmentFile(
        bytes,
        "design notes.pdf"
      );
      const second = await manager.createAttachmentFile(
        bytes,
        "design notes.pdf"
      );
      const otherName = await manager.createAttachmentFile(bytes, "copy.pdf");
      createdFiles.push(first, otherName);
      assert.strictEqual(first, second);
      assert.strictEqual(
        path.basename(path.dirname(first)),
        require("crypto")
          .createHash("sha256")
          .update(bytes)
          .digest("hex")
          .slice(0, 12)
      );
      assert.strictEqual(path.basename(first), "design notes.pdf");
      assert.notStrictEqual(first, otherName);
      const stale = new Date(Date.now() - 60 * 60 * 1000);
      await fs.promises.utimes(first, stale, stale);
      const before = (await fs.promises.stat(first)).mtimeMs;
      await manager.createAttachmentFile(bytes, "design notes.pdf");
      assert.ok((await fs.promises.stat(first)).mtimeMs > before);
    });

    test("streams host copies, rejects invalid sizes, and leaves no final partial file", async () => {
      class SmallLimitManager extends TempFileManager {
        protected override getMaxDroppedFileCopyBytes(): number {
          return 8;
        }
      }
      manager = freshManager();
      manager = new SmallLimitManager(workspaceRoot);
      const source = path.join(workspaceRoot, "design notes.pdf");
      await fs.promises.writeFile(source, Buffer.from("pdf bytes"));
      await assert.rejects(
        manager.copyAttachmentFile(source),
        /design notes\.pdf.*larger than the 8 B limit/
      );
      await fs.promises.writeFile(source, Buffer.from("pdf"));
      const copied = await manager.copyAttachmentFile(source);
      createdFiles.push(copied);
      assert.strictEqual(path.basename(copied), "design notes.pdf");
      assert.deepStrictEqual(
        await fs.promises.readFile(copied),
        Buffer.from("pdf")
      );
      const empty = path.join(workspaceRoot, "empty.pdf");
      await fs.promises.writeFile(empty, "");
      await assert.rejects(
        manager.copyAttachmentFile(empty),
        /empty file.*empty\.pdf/
      );
      await assert.rejects(
        manager.copyAttachmentFile(workspaceRoot),
        /regular file/
      );
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  suite("createPastedImageFile", () => {
    test("writes raw bytes to a pasted-image file in the target dir", async () => {
      manager = freshManager();
      const dir = manager.getAttachmentsDir();
      const data = Buffer.from([0, 1, 2, 3, 255]);
      const filePath = await manager.createPastedImageFile(data, "png", dir);
      createdFiles.push(filePath);
      assert.ok(
        path.basename(filePath).startsWith("pasted-image-"),
        `Expected pasted-image- prefix, got: ${filePath}`
      );
      assert.ok(filePath.endsWith(".png"));
      assert.deepStrictEqual(await fs.promises.readFile(filePath), data);
    });

    test("identical bytes dedup to a single content-addressed file", async () => {
      manager = freshManager();
      const dir = manager.getAttachmentsDir();
      const data = Buffer.from("same-image-bytes");
      const first = await manager.createPastedImageFile(data, "png", dir);
      const second = await manager.createPastedImageFile(data, "png", dir);
      createdFiles.push(first);
      assert.strictEqual(first, second, "same bytes should reuse one path");
      const images = (await fs.promises.readdir(dir)).filter((f) =>
        f.startsWith("pasted-image-")
      );
      assert.strictEqual(images.length, 1, "only one file should be written");
    });

    test("dedup is content-only: the filename ignores which workflow pasted it", async () => {
      manager = freshManager();
      const dir = manager.getAttachmentsDir();
      // Same bytes are all that matters — there is no workflow input to the
      // filename, so a second paste (conceptually from another workflow) into
      // the same flat store reuses the one file.
      const data = Buffer.from("shared-across-workflows");
      const a = await manager.createPastedImageFile(data, "png", dir);
      const b = await manager.createPastedImageFile(data, "png", dir);
      createdFiles.push(a);
      assert.strictEqual(a, b);
      const images = (await fs.promises.readdir(dir)).filter((f) =>
        f.startsWith("pasted-image-")
      );
      assert.strictEqual(images.length, 1);
    });

    test("different bytes produce different files", async () => {
      manager = freshManager();
      const dir = manager.getAttachmentsDir();
      const a = await manager.createPastedImageFile(
        Buffer.from("a"),
        "png",
        dir
      );
      const b = await manager.createPastedImageFile(
        Buffer.from("b"),
        "png",
        dir
      );
      createdFiles.push(a, b);
      assert.notStrictEqual(a, b);
    });

    test("dedup hit refreshes mtime", async () => {
      manager = freshManager();
      const dir = manager.getAttachmentsDir();
      const data = Buffer.from("touch-me");
      const filePath = await manager.createPastedImageFile(data, "png", dir);
      createdFiles.push(filePath);
      const stale = new Date(Date.now() - 60 * 60 * 1000);
      await fs.promises.utimes(filePath, stale, stale);
      const before = (await fs.promises.stat(filePath)).mtimeMs;
      await manager.createPastedImageFile(data, "png", dir);
      const after = (await fs.promises.stat(filePath)).mtimeMs;
      assert.ok(after > before, "mtime should be refreshed on a dedup hit");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  suite("createOutputCaptureFile", () => {
    test("writes readable range and full-channel filenames", async () => {
      manager = freshManager();
      const dir = manager.getAttachmentsDir();
      const rangePath = await manager.createOutputCaptureFile(
        "selected output",
        "agenthost",
        { startLine: 17, endLine: 28 },
        dir
      );
      const fullPath = await manager.createOutputCaptureFile(
        "whole output",
        "agenthost",
        undefined,
        dir
      );
      createdFiles.push(rangePath, fullPath);

      assert.match(
        path.basename(rangePath),
        /^output-agenthost-17-28-[0-9a-f]{12}\.log$/
      );
      assert.match(
        path.basename(fullPath),
        /^output-agenthost-full-[0-9a-f]{12}\.log$/
      );
      assert.strictEqual(
        await fs.promises.readFile(rangePath, "utf-8"),
        "selected output"
      );
    });

    test("truncates from the start and deduplicates identical final content", async () => {
      manager = freshManager();
      const dir = manager.getAttachmentsDir();
      const tail = "z".repeat(MAX_OUTPUT_SNAPSHOT_BYTES);
      const first = await manager.createOutputCaptureFile(
        `a${tail}`,
        "agenthost",
        undefined,
        dir
      );
      const second = await manager.createOutputCaptureFile(
        `b${tail}`,
        "agenthost",
        undefined,
        dir
      );
      createdFiles.push(first);

      assert.strictEqual(first, second);
      const written = await fs.promises.readFile(first, "utf-8");
      assert.ok(
        written.startsWith(
          `[ctrlyoke: output truncated — showing the last ${MAX_OUTPUT_SNAPSHOT_BYTES} of ${MAX_OUTPUT_SNAPSHOT_BYTES + 1} bytes]\n\n`
        )
      );
      assert.ok(written.endsWith(tail));
    });

    test("refreshes mtime on a dedup hit", async () => {
      manager = freshManager();
      const dir = manager.getAttachmentsDir();
      const filePath = await manager.createOutputCaptureFile(
        "touch-me",
        "agenthost",
        undefined,
        dir
      );
      createdFiles.push(filePath);
      const stale = new Date(Date.now() - 60 * 60 * 1000);
      await fs.promises.utimes(filePath, stale, stale);
      const before = (await fs.promises.stat(filePath)).mtimeMs;
      await manager.createOutputCaptureFile(
        "touch-me",
        "agenthost",
        undefined,
        dir
      );
      const after = (await fs.promises.stat(filePath)).mtimeMs;
      assert.ok(after > before, "mtime should be refreshed on a dedup hit");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  suite("cleanupOrphanedFiles — pasted images", () => {
    test("sweeps old pasted images in temp; spares fresh, unrelated, and attachments", async () => {
      manager = freshManager();
      const tempDir = path.join(workspaceRoot, ".ctrlyoke", "temp");
      const oldImg = await manager.createPastedImageFile(
        Buffer.from("old"),
        "png",
        tempDir
      );
      const freshImg = await manager.createPastedImageFile(
        Buffer.from("fresh"),
        "png",
        tempDir
      );
      // Unrelated binary the user happened to drop in temp — must be spared.
      const unrelated = path.join(tempDir, "keep-me.bin");
      await fs.promises.writeFile(unrelated, Buffer.from("keep"));
      // Committed attachment image — must NEVER be swept (cleanup only scans temp).
      const attachImg = await manager.createPastedImageFile(
        Buffer.from("committed"),
        "png",
        manager.getAttachmentsDir()
      );

      const past = new Date(Date.now() - 25 * 60 * 60 * 1000);
      await fs.promises.utimes(oldImg, past, past);
      await fs.promises.utimes(unrelated, past, past);
      await fs.promises.utimes(attachImg, past, past);

      await manager.cleanupOrphanedFiles();

      assert.ok(!fs.existsSync(oldImg), "old pasted image should be swept");
      assert.ok(fs.existsSync(freshImg), "fresh pasted image should remain");
      assert.ok(
        fs.existsSync(unrelated),
        "unrelated binary file should be spared"
      );
      assert.ok(
        fs.existsSync(attachImg),
        "attachment-folder image must never be swept"
      );
      createdFiles.push(freshImg, unrelated, attachImg);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  suite("cleanupOrphanedFiles — Claude hook settings", () => {
    test("sweeps old claude-hook-settings files; spares fresh ones", async () => {
      manager = freshManager();
      await manager.ensureTempDir();
      const tempDir = path.join(workspaceRoot, ".ctrlyoke", "temp");
      const oldSettings = path.join(
        tempDir,
        `${PATH_CONSTANTS.CLAUDE_HOOK_SETTINGS_PREFIX}old-run-p0.json`
      );
      const freshSettings = path.join(
        tempDir,
        `${PATH_CONSTANTS.CLAUDE_HOOK_SETTINGS_PREFIX}live-run-p1.json`
      );
      await fs.promises.writeFile(oldSettings, "{}");
      await fs.promises.writeFile(freshSettings, "{}");
      const past = new Date(Date.now() - 25 * 60 * 60 * 1000);
      await fs.promises.utimes(oldSettings, past, past);

      await manager.cleanupOrphanedFiles();

      assert.ok(
        !fs.existsSync(oldSettings),
        "orphaned hook settings should be swept"
      );
      assert.ok(
        fs.existsSync(freshSettings),
        "fresh hook settings may belong to a live run and must remain"
      );
      createdFiles.push(freshSettings);
    });
  });

  test("cleanupOrphanedFiles keeps agy logs for a week", async () => {
    manager = freshManager();
    const tempDir = path.join(workspaceRoot, ".ctrlyoke", "temp");
    fs.mkdirSync(tempDir, { recursive: true });
    const logAgedDays = (days: number) => {
      const file = path.join(
        tempDir,
        `${PATH_CONSTANTS.ANTIGRAVITY_LOG_PREFIX}${days}.log`
      );
      fs.writeFileSync(file, "");
      const time = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      fs.utimesSync(file, time, time);
      createdFiles.push(file);
      return file;
    };
    const idle = logAgedDays(2);
    const orphaned = logAgedDays(8);

    await manager.cleanupOrphanedFiles();

    assert.ok(fs.existsSync(idle));
    assert.ok(!fs.existsSync(orphaned));
  });

  // ──────────────────────────────────────────────────────────────────────────
  suite("getRelativePath", () => {
    test("returns workspace-relative path for a file inside workspaceRoot", () => {
      manager = freshManager();
      const abs = path.join(
        workspaceRoot,
        ".ctrlyoke",
        "temp",
        "some.prompt.md"
      );
      const rel = manager.getRelativePath(abs);
      assert.ok(!path.isAbsolute(rel), "result should be relative");
      assert.ok(rel.includes(".ctrlyoke"), "should contain .ctrlyoke segment");
    });
  });
});
