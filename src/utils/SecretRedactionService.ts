import { REDACTION_MARKER, redactPreviewText } from "../types/PreviewRedactor";
import { ConfigurationUtils } from "./ConfigurationUtils";

/** A run-owned collection of values that must never cross an output boundary. */
export class RunSecretRedactor {
  private readonly exactSecrets = new Set<string>();
  private version = 0;

  addResolvedValues(values: Readonly<Record<string, string>>): void {
    for (const value of Object.values(values)) {
      for (const candidate of deterministicSecretRepresentations(value)) {
        if (candidate.length > 0) {
          if (!this.exactSecrets.has(candidate)) {
            this.exactSecrets.add(candidate);
            this.version += 1;
          }
        }
      }
    }
  }

  clear(): void {
    if (this.exactSecrets.size > 0) {
      this.exactSecrets.clear();
      this.version += 1;
    }
  }

  getVersion(): number {
    return this.version;
  }

  getExactSecrets(): readonly string[] {
    return [...this.exactSecrets];
  }
}

/**
 * Process-wide output boundary used by extension, CLI, and hosted transports.
 * Active runs register their redactors only for the duration of execution.
 */
export class SecretRedactionService {
  private readonly activeRuns = new Set<RunSecretRedactor>();
  private readonly protectedValues = new Set<string>();
  private revision = 0;
  private readonly redactedObjects = new WeakMap<object, string>();

  register(redactor: RunSecretRedactor): () => void {
    if (!this.activeRuns.has(redactor)) {
      this.activeRuns.add(redactor);
      this.revision += 1;
    }
    return () => {
      if (this.activeRuns.delete(redactor)) {
        this.revision += 1;
      }
      redactor.clear();
    };
  }

  /**
   * Exempt a value from redaction — e.g. the hosted server's own connection
   * token, which legitimately appears shaped like `token=<hex>` in URLs
   * ctrlyoke generates itself (the manifest link, the settings "copy URL"
   * button). Those are not leaked user credentials; the client needs the
   * value verbatim to keep using the app. This is independent from
   * `RunSecretRedactor` (actual resolved managed-secret values) — a value
   * would only ever land in both sets by coincidence.
   */
  protectValue(value: string): () => void {
    if (value.length > 0) {
      if (!this.protectedValues.has(value)) {
        this.protectedValues.add(value);
        this.revision += 1;
      }
    }
    return () => {
      if (this.protectedValues.delete(value)) {
        this.revision += 1;
      }
    };
  }

  /** Stable key for the effective exact and heuristic redaction configuration. */
  getRedactionGeneration(): string {
    return this.getRedactionGenerationWithHeuristic(
      ConfigurationUtils.isHeuristicSecretRedactionEnabled()
    );
  }

  private getRedactionGenerationWithHeuristic(
    heuristicEnabled: boolean
  ): string {
    const redactorVersions = [...this.activeRuns]
      .map((redactor) => redactor.getVersion())
      .join(",");
    return `${this.revision}:${redactorVersions}:${heuristicEnabled ? 1 : 0}`;
  }

  /** Record an object as already redacted at the current configuration. */
  markRedacted<T extends object>(value: T): T {
    this.redactedObjects.set(value, this.getRedactionGeneration());
    return value;
  }

  isRedactedAtCurrentGeneration(value: object): boolean {
    return this.redactedObjects.get(value) === this.getRedactionGeneration();
  }

  redactText(text: string): string {
    return this.redactTextWithSettings(
      text,
      this.getActiveExactSecrets(),
      ConfigurationUtils.isHeuristicSecretRedactionEnabled()
    );
  }

  /** Exact values currently registered by active runs, excluding exemptions. */
  getActiveExactSecrets(): readonly string[] {
    const exactSecrets = new Set<string>();
    for (const redactor of this.activeRuns) {
      for (const secret of redactor.getExactSecrets()) {
        if (!this.protectedValues.has(secret)) {
          exactSecrets.add(secret);
        }
      }
    }
    return [...exactSecrets];
  }

  /** Apply the same matcher as redactText with a caller's active-secret snapshot. */
  redactTextWithSecrets(text: string, exactSecrets: readonly string[]): string {
    return this.redactTextWithSettings(
      text,
      exactSecrets,
      ConfigurationUtils.isHeuristicSecretRedactionEnabled()
    );
  }

  private redactTextWithSettings(
    text: string,
    exactSecrets: readonly string[],
    heuristicEnabled: boolean
  ): string {
    return redactPreviewText(
      text,
      [],
      exactSecrets,
      [...this.protectedValues],
      heuristicEnabled
    ).text;
  }

  /** Redact a transport/persistence DTO without mutating the caller's object. */
  redactValue<T>(value: T): T {
    const heuristicEnabled =
      ConfigurationUtils.isHeuristicSecretRedactionEnabled();
    return this.redactValueInternal(
      value,
      new WeakMap<object, unknown>(),
      this.getActiveExactSecrets(),
      heuristicEnabled,
      this.getRedactionGenerationWithHeuristic(heuristicEnabled)
    ) as T;
  }

  private redactValueInternal(
    value: unknown,
    seen: WeakMap<object, unknown>,
    exactSecrets: readonly string[],
    heuristicEnabled: boolean,
    generation: string
  ): unknown {
    if (typeof value === "string") {
      return this.redactTextWithSettings(value, exactSecrets, heuristicEnabled);
    }
    if (value === null || typeof value !== "object") {
      return value;
    }
    if (seen.has(value)) {
      return seen.get(value);
    }
    if (this.redactedObjects.get(value) === generation) {
      return value;
    }
    if (value instanceof Date || value instanceof RegExp) {
      return value;
    }
    if (Array.isArray(value)) {
      const result: unknown[] = [];
      seen.set(value, result);
      for (const item of value) {
        result.push(
          this.redactValueInternal(
            item,
            seen,
            exactSecrets,
            heuristicEnabled,
            generation
          )
        );
      }
      return result;
    }

    const result: Record<string, unknown> = {};
    seen.set(value, result);
    for (const [key, item] of Object.entries(value)) {
      result[key] = this.redactValueInternal(
        item,
        seen,
        exactSecrets,
        heuristicEnabled,
        generation
      );
    }
    return result;
  }
}

export const secretRedactionService = new SecretRedactionService();

/**
 * Incremental exact-secret redaction for arbitrary output chunks. Only suffixes
 * that could begin a currently registered exact value are delayed.
 */
export class StreamingSecretRedactor {
  private held = "";

  constructor(
    private readonly service: SecretRedactionService = secretRedactionService
  ) {}

  push(chunk: string): string {
    const exactSecrets = this.service.getActiveExactSecrets();
    if (exactSecrets.length === 0) {
      const pending = this.held;
      this.held = "";
      return pending + chunk;
    }

    const redacted = this.service.redactTextWithSecrets(
      this.held + chunk,
      exactSecrets
    );
    const safeBoundary =
      redacted.lastIndexOf(REDACTION_MARKER) +
      (redacted.includes(REDACTION_MARKER) ? REDACTION_MARKER.length : 0);
    let holdLength = 0;
    for (const secret of exactSecrets) {
      const maxPrefixLength = Math.min(secret.length - 1, redacted.length);
      for (let length = maxPrefixLength; length > holdLength; length -= 1) {
        if (length > redacted.length - safeBoundary) {
          continue;
        }
        if (redacted.endsWith(secret.slice(0, length))) {
          holdLength = length;
          break;
        }
      }
    }

    this.held = holdLength > 0 ? redacted.slice(-holdLength) : "";
    return holdLength > 0 ? redacted.slice(0, -holdLength) : redacted;
  }

  flush(): string {
    const held = this.held;
    this.held = "";
    return held;
  }
}

/**
 * JSON escaping is deterministic and commonly appears when a CLI echoes a
 * generated config. The raw value itself is also retained by this list so
 * ordinary quoted/shell forms are covered by the same exact matcher.
 */
function deterministicSecretRepresentations(value: string): string[] {
  const escaped = JSON.stringify(value);
  return [value, escaped && escaped.length >= 2 ? escaped.slice(1, -1) : value];
}

export { REDACTION_MARKER };
