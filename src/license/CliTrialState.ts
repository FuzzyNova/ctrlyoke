/**
 * Storage for the companion CLI's remote-access Evaluation Trial.
 *
 * LICENSE §2(d) gives each installation one trial, and counts the VS Code
 * extension and the companion CLI on a Host Machine as separate installations.
 * The extension keeps its trial in `globalState`. Every copy of the CLI on the
 * machine (npm, the copy bundled in the VSIX, `npx`) records it in
 * `<ctrlyokeStateHome>/license/trial.json`.
 *
 * Node-only.
 */

import * as fs from "fs";
import * as path from "path";
import { NODE_ERROR_CODES } from "../types/DashboardConstants";
import { writeFileAtomic } from "../utils/AtomicFileUtils";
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

function cliTrialStateFilePath(): string {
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

  constructor(private readonly filePath: string = cliTrialStateFilePath()) {}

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

/** The license service every Node host (CLI, server) uses. */
export function createNodeLicenseService(
  secretStore: SecretStore
): LicenseService {
  return new LicenseService(secretStore, {
    trialState: new FileTrialStateStore(),
  });
}
