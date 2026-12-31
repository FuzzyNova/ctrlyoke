import type {
  UpdateCheckTimer,
  UpdateCheckTimerApi,
} from "../../utils/UpdateCheckService";

/** Timers a test fires by hand. */
export class FakeUpdateCheckTimers implements UpdateCheckTimerApi {
  private nextId = 0;
  readonly callbacks = new Map<number, () => void>();

  setTimeout(callback: () => void): UpdateCheckTimer {
    const id = ++this.nextId;
    this.callbacks.set(id, callback);
    return id as unknown as UpdateCheckTimer;
  }

  clearTimeout(timer: UpdateCheckTimer): void {
    this.callbacks.delete(timer as unknown as number);
  }

  /** Fires the pending timer and waits until the next one is scheduled. */
  async tick(): Promise<void> {
    const [id, callback] = [...this.callbacks][0]!;
    this.callbacks.delete(id);
    callback();
    const deadline = Date.now() + 10_000;
    while (this.callbacks.size === 0) {
      if (Date.now() > deadline) throw new Error("No timer was rescheduled");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}
