import { Log } from "../../../utils/Log";
import { getClaudeContextWindowSize } from "../../../utils/ModelConstants";
import { ClaudeContextWindowClient } from "./ClaudeContextWindowClient";
import { CLAUDE_MODEL_SENTINELS } from "./ClaudeProtocolConstants";

/** Asks Claude Code for a model's context window; rejects when it cannot. */
export type ClaudeContextWindowProbe = (model: string) => Promise<number>;

/**
 * How long a failed probe suppresses retries for that model. The log parser
 * resolves a window on every assistant event, so without this a missing or
 * old `claude` would be spawned once per event.
 */
const PROBE_FAILURE_COOLDOWN_MS = 5 * 60_000;

/**
 * What ctrlyoke knows about Claude models' context windows, learned from
 * Claude Code itself instead of a hand-kept table.
 *
 * The answer comes from two places: Claude's own `modelUsage.contextWindow` on
 * a headless `result` event (free, so it is `record`ed whenever seen), and a
 * `get_context_usage` probe (`ClaudeContextWindowClient`) that costs no turn.
 * `resolve` is synchronous because parsers call it per event: it returns what
 * is known, otherwise starts the probe in the background and answers with
 * `getClaudeContextWindowSize`'s offline estimate until the probe lands.
 */
export class ClaudeContextWindowRegistry {
  private readonly known = new Map<string, number>();
  private readonly inFlight = new Set<string>();
  private readonly failedAt = new Map<string, number>();

  constructor(
    private probe: ClaudeContextWindowProbe,
    private readonly now: () => number = Date.now
  ) {}

  /** Swap the probe (tests pin it so no real `claude` is spawned). */
  setProbe(probe: ClaudeContextWindowProbe): void {
    this.probe = probe;
  }

  /** Forget everything learned; tests use it to isolate cases. */
  clear(): void {
    this.known.clear();
    this.inFlight.clear();
    this.failedAt.clear();
  }

  /** Remember a window Claude reported for `model`. */
  record(model: string, size: number): void {
    if (!isProbeableModel(model) || !Number.isFinite(size) || size <= 0) return;
    this.known.set(model, size);
  }

  /** The window Claude reported for `model`, if it has been learned. */
  lookup(model: string): number | undefined {
    return this.known.get(model);
  }

  /**
   * The window for `model`: the learned value, else the offline estimate while
   * a probe is started in the background.
   */
  resolve(model: string): number {
    const known = this.known.get(model);
    if (known !== undefined) return known;
    this.request(model);
    return getClaudeContextWindowSize(model);
  }

  private request(model: string): void {
    if (!isProbeableModel(model) || this.inFlight.has(model)) return;
    const failedAt = this.failedAt.get(model);
    if (
      failedAt !== undefined &&
      this.now() - failedAt < PROBE_FAILURE_COOLDOWN_MS
    ) {
      return;
    }
    this.inFlight.add(model);
    this.probe(model)
      .then((size) => {
        this.failedAt.delete(model);
        this.record(model, size);
      })
      .catch((error: unknown) => {
        this.failedAt.set(model, this.now());
        Log.debug(
          `[ClaudeContextWindowRegistry] no context window for "${model}": ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      })
      .finally(() => {
        this.inFlight.delete(model);
      });
  }
}

function isProbeableModel(model: string): boolean {
  return model !== "" && model !== CLAUDE_MODEL_SENTINELS.SYNTHETIC;
}

/** Shared by every Claude parser in the process; windows are per model, not per run. */
export const claudeContextWindows = new ClaudeContextWindowRegistry((model) =>
  new ClaudeContextWindowClient().getContextWindow(model)
);
