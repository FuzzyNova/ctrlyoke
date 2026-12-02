import { writeFileAtomic } from "../../utils/AtomicFileUtils";
import {
  LIVE_USAGE_READ_STATUS,
  LIVE_USAGE_SCHEMA_VERSION,
  readLiveUsageFile,
  type LiveUsageEntry,
  type LiveUsageFile,
} from "../../utils/LiveUsageFile";
import { Log } from "../../utils/Log";

/** At most one write per run in this window; a trailing write lands the last reading. */
export const LIVE_USAGE_WRITE_INTERVAL_MS = 2000;

export interface LiveUsageRecorderOptions {
  intervalMs?: number;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Writes a run's `live-usage.json` for the host executing it (extension host
 * or CLI, through `WorkflowExecutor`). Throttled with a trailing write, atomic,
 * and best effort: a failed write is logged once and never fails the step.
 */
export class LiveUsageRecorder {
  private readonly intervalMs: number;
  private readonly now: () => number;
  private readonly setTimer: (cb: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly entries = new Map<string, LiveUsageEntry>();
  private loaded = false;
  private disabled = false;
  private dirty = false;
  private lastWriteAt: number | undefined;
  private timer: unknown;
  private writeChain: Promise<void> = Promise.resolve();
  private warned = false;

  constructor(
    private readonly filePath: string,
    options: LiveUsageRecorderOptions = {}
  ) {
    this.intervalMs = options.intervalMs ?? LIVE_USAGE_WRITE_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    this.setTimer =
      options.setTimer ??
      ((cb, ms) => {
        const handle = setTimeout(cb, ms);
        handle.unref?.();
        return handle;
      });
    this.clearTimer =
      options.clearTimer ??
      ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** Records a reading for `key` and schedules a write. Never throws. */
  record(key: string, entry: LiveUsageEntry): void {
    if (this.disabled) {
      return;
    }
    this.entries.set(key, entry);
    this.dirty = true;
    const sinceLast =
      this.lastWriteAt === undefined ? Infinity : this.now() - this.lastWriteAt;
    if (sinceLast >= this.intervalMs) {
      this.clearPendingTimer();
      this.enqueueWrite();
    } else if (this.timer === undefined) {
      this.timer = this.setTimer(() => {
        this.timer = undefined;
        this.enqueueWrite();
      }, this.intervalMs - sinceLast);
    }
  }

  /** Writes any pending reading now and waits for in-flight writes. */
  async flush(): Promise<void> {
    this.clearPendingTimer();
    if (this.dirty) {
      this.enqueueWrite();
    }
    await this.writeChain;
  }

  private clearPendingTimer(): void {
    if (this.timer !== undefined) {
      this.clearTimer(this.timer);
      this.timer = undefined;
    }
  }

  private enqueueWrite(): void {
    this.lastWriteAt = this.now();
    this.writeChain = this.writeChain.then(() => this.write());
  }

  private async write(): Promise<void> {
    if (this.disabled || !this.dirty) {
      return;
    }
    this.dirty = false;
    try {
      if (!this.loaded) {
        this.loaded = true;
        const existing = await readLiveUsageFile(this.filePath);
        if (existing.status === LIVE_USAGE_READ_STATUS.NEWER) {
          // A newer ctrlyoke owns this file: never write it.
          this.disabled = true;
          return;
        }
        if (existing.status === LIVE_USAGE_READ_STATUS.OK) {
          for (const [key, entry] of Object.entries(existing.file.steps)) {
            if (!this.entries.has(key)) {
              this.entries.set(key, entry);
            }
          }
        }
      }
      const file: LiveUsageFile = {
        schemaVersion: LIVE_USAGE_SCHEMA_VERSION,
        steps: Object.fromEntries(this.entries),
      };
      await writeFileAtomic(this.filePath, JSON.stringify(file));
    } catch (error) {
      this.dirty = true;
      if (!this.warned) {
        this.warned = true;
        Log.warn(
          `[LiveUsageRecorder] Could not write ${this.filePath}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }
  }
}
