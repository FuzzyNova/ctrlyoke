/**
 * Machine-wide storage for the remote-access Evaluation Trial.
 *
 * LICENSE §2(d) gives one trial per Host Machine, shared by every ctrlyoke
 * installation on it. The CLI and the extension therefore both record the
 * trial start in `<ctrlyokeStateHome>/license/trial.json`. The extension also
 * keeps its older `globalState` copy, and {@link EarliestTrialStateStore}
 * reads the earlier of the two, so a trial started before this file existed
 * still counts.
 *
 * Node-only.
 */

import * as fs from "fs";
import * as path from "path";
import { writeFileAtomic } from "../utils/AtomicFileUtils";
import { NODE_ERROR_CODES } from "../types/DashboardConstants";
import { hasErrnoCode } from "../utils/ErrorUtils";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
  assertWritableSchema,
} from "../utils/PersistedSchemaGuard";
import { ctrlyokeStateHome } from "../utils/ProjectStatePaths";
import type { SecretStore } from "../platform/SecretStore";
import { LicenseService, type LicenseTrialStateStore } from "./LicenseService";

const TRIAL_SCHEMA_VERSION =
  CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.REMOTE_ACCESS_TRIAL];

interface TrialStateFile {
  schemaVersion: number;
  values: Record<string, unknown>;
}

export function machineTrialStateFilePath(): string {
  return path.join(ctrlyokeStateHome(), "license", "trial.json");
}

/**
 * The trial record file. Reads go to disk each time until a value is found,
 * because another ctrlyoke process on the machine may start the trial; a
 * stored start time never changes, so it is cached once seen.
 *
 * A missing file reads as "no trial yet". A malformed or unreadable file
 * throws, which `LicenseService` treats as unknown trial state and fails
 * closed. A file written by a newer ctrlyoke can be read but not written.
 */
export class FileTrialStateStore implements LicenseTrialStateStore {
  private readonly cached = new Map<string, unknown>();
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string = machineTrialStateFilePath()
  ) {}

  get<T>(key: string): T | undefined {
    if (this.cached.has(key)) return this.cached.get(key) as T;
    const value = this.read()?.values[key];
    if (value !== undefined) this.cached.set(key, value);
    return value as T | undefined;
  }

  update(key: string, value: unknown): Promise<void> {
    this.pendingWrite = this.pendingWrite
      .catch(() => undefined)
      .then(async () => {
        const current = this.read();
        if (current) {
          assertWritableSchema(
            PERSISTED_STORES.REMOTE_ACCESS_TRIAL,
            current,
            this.filePath
          );
        }
        const values = { ...current?.values };
        if (value === undefined) delete values[key];
        else values[key] = value;
        const next: TrialStateFile = {
          schemaVersion: TRIAL_SCHEMA_VERSION,
          values,
        };
        await fs.promises.mkdir(path.dirname(this.filePath), {
          recursive: true,
        });
        await writeFileAtomic(
          this.filePath,
          `${JSON.stringify(next, null, 2)}\n`
        );
        this.cached.delete(key);
      });
    return this.pendingWrite;
  }

  private read(): TrialStateFile | undefined {
    let text: string;
    try {
      text = fs.readFileSync(this.filePath, "utf8");
    } catch (error) {
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return undefined;
      throw error;
    }
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as Partial<TrialStateFile>).values !== "object" ||
      (parsed as Partial<TrialStateFile>).values === null
    ) {
      throw new Error(`Malformed remote-access trial record: ${this.filePath}`);
    }
    return parsed as TrialStateFile;
  }
}

/**
 * Combines trial stores: reads the earliest numeric value any of them holds
 * and writes to all of them. A store that fails to read is skipped while
 * another can still be read; when every store fails, the read throws so the
 * trial fails closed. A write succeeds when at least one store took it.
 */
export class EarliestTrialStateStore implements LicenseTrialStateStore {
  private readonly stores: readonly LicenseTrialStateStore[];

  constructor(stores: readonly LicenseTrialStateStore[]) {
    if (stores.length === 0) {
      throw new Error("EarliestTrialStateStore needs at least one store.");
    }
    this.stores = stores;
  }

  get<T>(key: string): T | undefined {
    let earliest: number | undefined;
    let other: unknown;
    let firstError: unknown;
    let readable = false;
    for (const store of this.stores) {
      let value: unknown;
      try {
        value = store.get<unknown>(key);
        readable = true;
      } catch (error) {
        firstError ??= error;
        continue;
      }
      if (typeof value === "number" && Number.isFinite(value)) {
        earliest = earliest === undefined ? value : Math.min(earliest, value);
      } else if (value !== undefined) {
        other ??= value;
      }
    }
    if (!readable) throw firstError;
    return (earliest ?? other) as T | undefined;
  }

  async update(key: string, value: unknown): Promise<void> {
    const results = await Promise.allSettled(
      this.stores.map((store) => Promise.resolve(store.update(key, value)))
    );
    if (results.every((result) => result.status === "rejected")) {
      throw (results[0] as PromiseRejectedResult).reason;
    }
  }
}

/**
 * The trial store for a host: the machine-wide file, combined with the host's
 * own store when it has one (the extension's `globalState`).
 */
export function createMachineTrialStateStore(
  hostStore?: LicenseTrialStateStore
): LicenseTrialStateStore {
  const fileStore = new FileTrialStateStore();
  return hostStore
    ? new EarliestTrialStateStore([fileStore, hostStore])
    : fileStore;
}

/** The license service every Node host (CLI, server) uses. */
export function createNodeLicenseService(
  secretStore: SecretStore
): LicenseService {
  return new LicenseService(secretStore, {
    trialState: createMachineTrialStateStore(),
  });
}
