import * as path from "path";
import * as fs from "fs";
import * as crypto from "crypto";
import { pipeline } from "stream/promises";
import { Transform } from "stream";
import { Log } from "./Log";
import { PATH_CONSTANTS } from "./ConfigurationUtils";
import {
  MAX_OUTPUT_SNAPSHOT_BYTES,
  MAX_DROPPED_FILE_COPY_BYTES,
  MAX_PASTED_IMAGE_BYTES,
  TempFileCategory,
  NODE_ERROR_CODES,
} from "../types/DashboardConstants";
import { hasErrnoCode } from "./ErrorUtils";
import { sanitizeFileName } from "./SafePathSegment";
import { formatBytes } from "./ByteFormat";

/** The user-facing refusal for a file over an attachment size limit. */
export function attachmentTooLargeMessage(
  action: "attach" | "copy",
  name: string,
  maxBytes: number
): string {
  return `Cannot ${action} "${name}": the file is larger than the ${formatBytes(maxBytes)} limit.`;
}

/**
 * TempFileManager - Manages temporary prompt files in .ctrlyoke/temp/
 *
 * Handles:
 * - Creating temp directory structure
 * - Writing prompt files with unique names
 * - Cleanup of individual files after execution
 * - Cleanup of orphaned files on extension activation
 *
 * DESIGN PRINCIPLES:
 * - Single Responsibility: Only manages temp files
 * - No side effects: Explicit cleanup calls
 * - Graceful failures: Never throw on cleanup
 */
export class TempFileManager {
  private readonly TEMP_DIR_NAME = PATH_CONSTANTS.CTRLYOKE_DIR;
  private readonly TEMP_SUBDIR_NAME = PATH_CONSTANTS.TEMP_DIR;
  private readonly MCP_CONFIG_PREFIX = "mcp-config";
  private readonly AGY_STATUSLINE_PREFIX = "agy-statusline-";
  private readonly AGY_PERMISSION_PREFIX = "antigravity-permissions-";
  private readonly CLAUDE_STATUSLINE_PREFIX = "claude-statusline-";
  // Filename marker for pasted images. Kept in the name (not just the extension)
  // so the temp orphan sweep can target these regardless of image extension
  // without allow-listing arbitrary binary files a user may have dropped in temp.
  private readonly PASTED_IMAGE_PREFIX = "pasted-image-";
  private readonly MAX_FILE_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours
  /** Longer, because a terminal left open keeps writing its log and may be reused. */
  private readonly MAX_AGY_LOG_AGE_MS = 7 * this.MAX_FILE_AGE_MS;

  private workspaceRoot: string;
  private tempDir: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
    this.tempDir = path.join(
      workspaceRoot,
      this.TEMP_DIR_NAME,
      this.TEMP_SUBDIR_NAME
    );
  }

  /**
   * The persistent directory for pasted images and dropped-file attachments:
   * `.ctrlyoke/attachments/`.
   *
   * It is not grouped per workflow. Pasted images remain flat, while dropped
   * files use a content-hash subdirectory and retain a sanitized original name.
   *
   * A sibling of `temp/`, and like it **gitignored** — but for a different
   * reason. `temp/` is swept per turn; this store persists. It is ignored
   * because most of what lands here belongs to ephemeral run work (debug
   * screenshots pasted mid-conversation), and one directory cannot be both
   * ignored for those and tracked for the assets of a durable workflow. Save As
   * resolves it: exporting a workflow copies the assets it actually references
   * into a tracked sibling `<workflow>.assets/` and rewrites the references, so
   * the exported artifact is self-contained without this store ever being
   * committed. Un-ignoring it would commit every unrelated paste and still not
   * make an export complete. See `ui.instructions.md` ("Save As owns bundle
   * portability").
   */
  getAttachmentsDir(): string {
    return path.join(
      this.workspaceRoot,
      this.TEMP_DIR_NAME,
      PATH_CONSTANTS.ATTACHMENTS_DIR
    );
  }

  /**
   * Ensure temp directory exists
   * Creates .ctrlyoke/temp/ if needed
   */
  async ensureTempDir(): Promise<void> {
    try {
      await fs.promises.mkdir(this.tempDir, { recursive: true });
    } catch (err) {
      Log.error(`[TempFileManager] Failed to create temp directory: ${err}`);
      throw new Error(`Cannot create temp directory: ${this.tempDir}`);
    }
  }

  /**
   * Short random ID that is the sole uniquifier for categorized temp files.
   * Parallel steps and concurrent runs can plan the same workflow name and
   * step at the same instant, so no time-based component is safe here. 8 hex
   * chars keeps temp file names readable in the harness prompt; any residual
   * collision fails loudly because writeCategoryFile writes with the exclusive
   * `wx` flag.
   */
  static createPlanId(): string {
    return crypto.randomBytes(4).toString("hex");
  }

  /**
   * Return the path a categorized file would use without touching the file
   * system. The caller can pass the result to writeCategoryFile later.
   */
  getCategoryFilePath(
    category: TempFileCategory,
    originalFilePath?: string,
    stepNumber?: number,
    partNumber?: number,
    planId = TempFileManager.createPlanId()
  ): string {
    const basename = originalFilePath
      ? this.sanitizeBasename(originalFilePath)
      : "prompt";
    const stepSuffix = stepNumber ? `-${stepNumber}` : "";
    const partSuffix = partNumber !== undefined ? `.${partNumber}` : "";
    const filename = `${basename}${stepSuffix}-${planId}.${category}${partSuffix}.md`;
    return path.join(this.tempDir, filename);
  }

  /** Write a previously planned categorized file at its exact planned path. */
  async writeCategoryFile(filePath: string, content: string): Promise<void> {
    await this.ensureTempDir();
    try {
      await fs.promises.writeFile(filePath, content, {
        encoding: "utf-8",
        flag: "wx",
      });
    } catch (err) {
      Log.error(`[TempFileManager] Failed to write category temp file: ${err}`);
      throw new Error(`Cannot write category temp file: ${filePath}`);
    }
  }

  /**
   * Write a pasted clipboard image to disk using a content-addressed filename.
   *
   * The filename is derived from the SHA-256 of the image bytes
   * (`pasted-image-<hash12>.<ext>`), so identical images collapse to a single
   * file: pasting the same image N times yields one file and N references to it,
   * and a paste byte-identical to an existing file reuses that file. Because all
   * pastes target the one flat `.ctrlyoke/attachments/` folder (see
   * {@link getAttachmentsDir}), this dedup is **global** — the same image pasted
   * into any number of different workflows is stored exactly once.
   *
   * On a dedup hit the file's mtime is refreshed via `utimes()`. Harmless for the
   * never-swept attachments folder; it matters only if a caller ever points this
   * at `.ctrlyoke/temp/` (e.g. the embedded-image stretch), where the 24h orphan
   * sweep is mtime-based and could otherwise reap a still-referenced file.
   *
   * @param data Decoded image bytes
   * @param extension Image extension without a dot (e.g. "png", "jpg")
   * @param targetDir Absolute destination directory (normally the attachments dir)
   * @returns Absolute path to the written (or reused) file
   */
  async createPastedImageFile(
    data: Buffer,
    extension: string,
    targetDir: string
  ): Promise<string> {
    await fs.promises.mkdir(targetDir, { recursive: true });
    const hash = crypto
      .createHash("sha256")
      .update(data)
      .digest("hex")
      .slice(0, 12);
    const filename = `${this.PASTED_IMAGE_PREFIX}${hash}.${extension}`;
    const filePath = path.join(targetDir, filename);

    return this.writeOrRefreshFile(filePath, "pasted image", async () =>
      fs.promises.writeFile(filePath, data)
    );
  }

  /** Store browser-provided bytes as a named, content-addressed attachment. */
  async createAttachmentFile(data: Buffer, name: string): Promise<string> {
    const safeName = sanitizeFileName(name);
    if (data.length === 0)
      throw new Error(`Cannot attach empty file "${safeName}"`);
    if (data.length > MAX_PASTED_IMAGE_BYTES) {
      throw new Error(
        attachmentTooLargeMessage("attach", safeName, MAX_PASTED_IMAGE_BYTES)
      );
    }
    const hash = crypto
      .createHash("sha256")
      .update(data)
      .digest("hex")
      .slice(0, 12);
    const dir = path.resolve(this.getAttachmentsDir(), hash);
    await fs.promises.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, safeName);
    return this.writeOrRefreshFile(filePath, "attachment", async () =>
      fs.promises.writeFile(filePath, data)
    );
  }

  /** Stream a host-side file into the content-addressed attachment store. */
  async copyAttachmentFile(sourcePath: string, name?: string): Promise<string> {
    const safeName = sanitizeFileName(name ?? path.basename(sourcePath));
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(sourcePath);
    } catch {
      throw new Error(
        `Cannot copy attachment "${safeName}": source file is unavailable`
      );
    }
    if (!stat.isFile())
      throw new Error(
        `Cannot copy "${safeName}": source is not a regular file`
      );
    if (stat.size === 0)
      throw new Error(`Cannot copy empty file "${safeName}"`);
    const maxBytes = this.getMaxDroppedFileCopyBytes();
    if (stat.size > maxBytes) {
      throw new Error(attachmentTooLargeMessage("copy", safeName, maxBytes));
    }

    const attachmentsDir = path.resolve(this.getAttachmentsDir());
    await fs.promises.mkdir(attachmentsDir, { recursive: true });
    const tempPath = path.join(
      attachmentsDir,
      `.attachment-${crypto.randomBytes(8).toString("hex")}.tmp`
    );
    const hash = crypto.createHash("sha256");
    let copiedBytes = 0;
    const hashAndLimit = new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        copiedBytes += chunk.length;
        if (copiedBytes > maxBytes) {
          callback(
            new Error(attachmentTooLargeMessage("copy", safeName, maxBytes))
          );
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        fs.createReadStream(sourcePath),
        hashAndLimit,
        fs.createWriteStream(tempPath, { flags: "wx" })
      );
      if (copiedBytes === 0)
        throw new Error(`Cannot copy empty file "${safeName}"`);
      const hash12 = hash.digest("hex").slice(0, 12);
      const targetDir = path.join(attachmentsDir, hash12);
      await fs.promises.mkdir(targetDir, { recursive: true });
      const filePath = path.join(targetDir, safeName);
      try {
        await fs.promises.access(filePath);
        await fs.promises.unlink(tempPath);
        return this.refreshFileMtime(filePath);
      } catch {
        try {
          await fs.promises.rename(tempPath, filePath);
          return filePath;
        } catch (error) {
          try {
            await fs.promises.access(filePath);
            await fs.promises.unlink(tempPath);
            return this.refreshFileMtime(filePath);
          } catch {
            throw error;
          }
        }
      }
    } catch (error) {
      await fs.promises.unlink(tempPath).catch(() => {});
      if (error instanceof Error && error.message.startsWith("Cannot copy"))
        throw error;
      Log.warn(`[TempFileManager] Failed to copy attachment: ${error}`);
      throw new Error(
        `Cannot copy attachment "${safeName}": the file could not be copied.`
      );
    }
  }

  /** Test seam for exercising the copy ceiling without allocating 32 MiB. */
  protected getMaxDroppedFileCopyBytes(): number {
    return MAX_DROPPED_FILE_COPY_BYTES;
  }

  private async writeOrRefreshFile(
    filePath: string,
    description: string,
    write: () => Promise<void>
  ): Promise<string> {
    try {
      await fs.promises.access(filePath);
      await this.refreshFileMtime(filePath);
      return filePath;
    } catch {
      try {
        await write();
        return filePath;
      } catch (err) {
        Log.error(
          `[TempFileManager] Failed to write ${description} file: ${err}`
        );
        throw new Error(`Cannot write ${description} file: ${filePath}`);
      }
    }
  }

  private async refreshFileMtime(filePath: string): Promise<string> {
    const now = new Date();
    await fs.promises.utimes(filePath, now, now).catch(() => {});
    return filePath;
  }

  /**
   * Write an output-panel snapshot using a content-addressed filename.
   *
   * UTF-8 content above {@link MAX_OUTPUT_SNAPSHOT_BYTES} is truncated from
   * the start, keeping the most recent bytes and prepending a marker before
   * hashing and writing. The final content hash therefore deduplicates
   * identical captures, including captures truncated to the same content.
   * Existing files are reused with a refreshed mtime, just like pasted image
   * attachments.
   *
   * @param text Captured output text
   * @param channel Mangled output-channel slug used in the filename
   * @param range Optional 1-based captured line range
   * @param targetDir Absolute destination directory (normally attachments)
   * @returns Absolute path to the written (or reused) file
   */
  async createOutputCaptureFile(
    text: string,
    channel: string,
    range: { startLine: number; endLine: number } | undefined,
    targetDir: string
  ): Promise<string> {
    await fs.promises.mkdir(targetDir, { recursive: true });

    const originalBytes = Buffer.from(text, "utf-8");
    let finalText = text;
    if (originalBytes.length > MAX_OUTPUT_SNAPSHOT_BYTES) {
      const keptText = originalBytes
        .subarray(-MAX_OUTPUT_SNAPSHOT_BYTES)
        .toString("utf-8");
      finalText =
        `[ctrlyoke: output truncated — showing the last ${MAX_OUTPUT_SNAPSHOT_BYTES} of ${originalBytes.length} bytes]\n\n` +
        keptText;
    }

    const finalBytes = Buffer.from(finalText, "utf-8");
    const hash = crypto
      .createHash("sha256")
      .update(finalBytes)
      .digest("hex")
      .slice(0, 12);
    const rangePart = range ? `${range.startLine}-${range.endLine}` : "full";
    const filename = `output-${channel}-${rangePart}-${hash}.log`;
    const filePath = path.join(targetDir, filename);

    return this.writeOrRefreshFile(filePath, "output snapshot", async () =>
      fs.promises.writeFile(filePath, finalText, "utf-8")
    );
  }

  /**
   * Delete a specific temp file
   * Does not throw on failure (logs error instead)
   *
   * Cleanup for a given workflow run is invoked from multiple lifecycle
   * points (retained-integration switch, pause/resume settlement, final
   * settlement — see WorkflowInstance's cleanup*Artifacts methods), and
   * several of those paths (e.g. MCP config files) use a deterministic,
   * non-run-unique filename. A second call legitimately finds the file
   * already gone, so a missing file is expected/benign, not a warning-worthy
   * failure — only surface unexpected errors (permissions, locks, etc.).
   *
   * @param filePath Absolute path to file to delete
   */
  async deleteFile(filePath: string): Promise<void> {
    try {
      await fs.promises.unlink(filePath);
    } catch (err) {
      if (hasErrnoCode(err, NODE_ERROR_CODES.ENOENT)) {
        return;
      }
      // Log but don't throw - cleanup is best-effort
      Log.warn(
        `[TempFileManager] Failed to delete temp file ${filePath}: ${err}`
      );
    }
  }

  /**
   * Delete multiple temp files
   * Does not throw on failure (logs warnings for individual failures)
   *
   * @param filePaths Array of absolute paths to files to delete
   */
  async deleteFiles(filePaths: string[]): Promise<void> {
    await Promise.all(filePaths.map((fp) => this.deleteFile(fp)));
  }

  /**
   * Clean up orphaned temp files older than 24 hours.
   * Called on extension activation to prevent temp directory bloat.
   *
   * Cleans two categories:
   * - Top-level prompt files (*.prompt.md) and MCP config files
   * - Notification JSON files in subdirectories (claude-notifications/, copilot-notifications/, etc.)
   *
   * @returns Number of files cleaned up
   */
  async cleanupOrphanedFiles(): Promise<number> {
    let cleanedCount = 0;

    try {
      // Check if temp directory exists
      try {
        await fs.promises.access(this.tempDir);
      } catch {
        // Directory doesn't exist - nothing to clean
        return 0;
      }

      const entries = await fs.promises.readdir(this.tempDir, {
        withFileTypes: true,
      });
      const now = Date.now();

      for (const entry of entries) {
        if (entry.isDirectory()) {
          // Clean notification subdirectories (claude-notifications/, copilot-notifications/, etc.)
          const subdir = path.join(this.tempDir, entry.name);
          cleanedCount += await this.cleanupOrphanedNotificationDir(
            subdir,
            now
          );
        } else {
          // Only process known top-level temp file types. Pasted images are
          // matched by the `pasted-image-` marker (regardless of extension)
          // rather than by allow-listing image extensions, so unrelated binary
          // files a user dropped in temp are never swept.
          const file = entry.name;
          const isTempFile =
            file.endsWith(".md") ||
            file.startsWith(this.MCP_CONFIG_PREFIX) ||
            file.startsWith(this.PASTED_IMAGE_PREFIX) ||
            file.startsWith(this.AGY_STATUSLINE_PREFIX) ||
            file.startsWith(this.AGY_PERMISSION_PREFIX) ||
            file.startsWith(PATH_CONSTANTS.ANTIGRAVITY_LOG_PREFIX) ||
            file.startsWith(this.CLAUDE_STATUSLINE_PREFIX) ||
            // Per-prompt `--settings` files are deleted in-session only via
            // the adapter's in-memory list, so a run whose terminal outlived
            // the extension host (reload, crash, window closed) leaves them.
            // A running Claude has already read its file, so age-based
            // reaping is safe even for a terminal kept open past 24h.
            file.startsWith(PATH_CONSTANTS.CLAUDE_HOOK_SETTINGS_PREFIX);
          if (!isTempFile) {
            continue;
          }

          const filePath = path.join(this.tempDir, file);
          try {
            const stats = await fs.promises.stat(filePath);
            const maxAgeMs = file.startsWith(
              PATH_CONSTANTS.ANTIGRAVITY_LOG_PREFIX
            )
              ? this.MAX_AGY_LOG_AGE_MS
              : this.MAX_FILE_AGE_MS;
            if (now - stats.mtimeMs > maxAgeMs) {
              await fs.promises.unlink(filePath);
              cleanedCount++;
              Log.trace(
                `[TempFileManager] Cleaned up orphaned temp file: ${file}`
              );
            }
          } catch (err) {
            // A sibling ctrlyoke instance (or the periodic sweep's own prior
            // pass) may have already deleted this stale file — benign race,
            // not a failure worth surfacing.
            if (!hasErrnoCode(err, NODE_ERROR_CODES.ENOENT)) {
              Log.warn(
                `[TempFileManager] Failed to process temp file ${file}: ${err}`
              );
            }
          }
        }
      }
    } catch (err) {
      // Log error but don't throw - cleanup is best-effort
      Log.warn(`[TempFileManager] Temp file cleanup failed: ${err}`);
    }

    return cleanedCount;
  }

  /**
   * Clean up orphaned JSON notification files in a notification subdirectory.
   * Only deletes files older than MAX_FILE_AGE_MS to avoid interfering with
   * any concurrently running workflows.
   */
  private async cleanupOrphanedNotificationDir(
    dirPath: string,
    now: number
  ): Promise<number> {
    let cleanedCount = 0;
    try {
      const files = await fs.promises.readdir(dirPath);
      for (const file of files) {
        if (!file.endsWith(".json")) {
          continue;
        }
        const filePath = path.join(dirPath, file);
        try {
          const stats = await fs.promises.stat(filePath);
          if (now - stats.mtimeMs > this.MAX_FILE_AGE_MS) {
            await fs.promises.unlink(filePath);
            cleanedCount++;
            Log.trace(
              `[TempFileManager] Cleaned up orphaned notification file: ${path.basename(dirPath)}/${file}`
            );
          }
        } catch (err) {
          // Benign race with a sibling instance/prior sweep pass — see the
          // matching comment in cleanupOrphanedFiles().
          if (!hasErrnoCode(err, NODE_ERROR_CODES.ENOENT)) {
            Log.warn(
              `[TempFileManager] Failed to process notification file ${file}: ${err}`
            );
          }
        }
      }
    } catch (err) {
      Log.warn(
        `[TempFileManager] Failed to clean notification dir ${dirPath}: ${err}`
      );
    }
    return cleanedCount;
  }

  /**
   * Sanitize basename from original file path for use in temp file names
   * Removes file extensions and special characters for CLI compatibility
   *
   * Matches PromptQueue.generateWorkingFilePath() sanitization approach:
   * - Lowercase for consistency
   * - Non-alphanumeric chars → hyphens
   * - Strip leading/trailing hyphens
   *
   * @param originalFilePath Path to original .ctrlyoke or .prompt file
   * @returns Sanitized basename suitable for temp file naming
   */
  private sanitizeBasename(originalFilePath: string): string {
    const originalBasename = path.basename(originalFilePath);
    return (
      originalBasename
        .replace(/\.ctrlyoke\.(json|yaml|yml)$/, "")
        .replace(/\.prompt\.(json|md)$/, "")
        .toLowerCase()
        // Strip ISO-style datetime suffix appended by generateWorkingFilePath
        // e.g. "new-workflow-2026-03-25t03-25-06" → "new-workflow"
        .replace(/-\d{4}-\d{2}-\d{2}t\d{2}-\d{2}-\d{2}$/, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "prompt"
    );
  }

  /**
   * Get workspace-relative path for a temp file
   * Used when sending @file references to CLI
   *
   * @param absolutePath Absolute path to temp file
   * @returns Workspace-relative path (e.g., ".ctrlyoke/temp/prompt-xxx.txt")
   */
  getRelativePath(absolutePath: string): string {
    return path.relative(this.workspaceRoot, absolutePath);
  }
}
