import * as fs from "node:fs";
import * as path from "node:path";
import { writeFileAtomic } from "./AtomicFileUtils";
import { withFileLock } from "./FileLockUtils";
import { ctrlyokeStateHome } from "./ProjectStatePaths";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
  isNewerSchemaVersion,
  readSchemaVersion,
} from "./PersistedSchemaGuard";

export const UPDATE_CHECK_STATE_FILE_NAME = "update-check.json";
export const UPDATE_CHECK_CONSENT_WORDING_VERSION = 1;
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface UpdateCheckState {
  schemaVersion: number;
  lastSuccessfulCheck?: {
    checkedAt: number;
    version: string;
    nodeEngine: string;
  };
  lastAutomaticAttemptAt?: number;
  consent?: { answeredAt: number; wordingVersion: number };
}

export interface UpdateCheckStateStore {
  read(): Promise<UpdateCheckState>;
  update(
    patch: Partial<Omit<UpdateCheckState, "schemaVersion">>
  ): Promise<UpdateCheckState>;
  claimAutomaticAttempt(now: number): Promise<boolean>;
}

/** A time in the future means the clock was set back; it must not block checks. */
function isWithinInterval(time: number | undefined, now: number): boolean {
  return (
    time !== undefined && time <= now && now - time < UPDATE_CHECK_INTERVAL_MS
  );
}

function emptyState(): UpdateCheckState {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.UPDATE_CHECK],
  };
}

export function updateCheckStateFilePath(
  stateHome = ctrlyokeStateHome()
): string {
  return path.join(stateHome, UPDATE_CHECK_STATE_FILE_NAME);
}

/** Shared per-machine file store. Reads corrupt/missing files as empty. */
export class FileUpdateCheckStateStore implements UpdateCheckStateStore {
  constructor(private readonly filePath = updateCheckStateFilePath()) {}

  async read(): Promise<UpdateCheckState> {
    return this.readUnlocked();
  }

  async update(
    patch: Partial<Omit<UpdateCheckState, "schemaVersion">>
  ): Promise<UpdateCheckState> {
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
    return withFileLock(this.filePath, async () => {
      const current = await this.readUnlocked();
      if (
        isNewerSchemaVersion(
          PERSISTED_STORES.UPDATE_CHECK,
          current.schemaVersion
        )
      )
        return current;
      const next = {
        ...current,
        ...patch,
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.UPDATE_CHECK],
      };
      await writeFileAtomic(this.filePath, JSON.stringify(next, null, 2));
      return next;
    });
  }

  async claimAutomaticAttempt(now: number): Promise<boolean> {
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
    return withFileLock(this.filePath, async () => {
      const current = await this.readUnlocked();
      if (
        isNewerSchemaVersion(
          PERSISTED_STORES.UPDATE_CHECK,
          current.schemaVersion
        )
      )
        return false;
      if (
        isWithinInterval(current.lastAutomaticAttemptAt, now) ||
        isWithinInterval(current.lastSuccessfulCheck?.checkedAt, now)
      )
        return false;
      const next = { ...current, lastAutomaticAttemptAt: now };
      await writeFileAtomic(this.filePath, JSON.stringify(next, null, 2));
      return true;
    });
  }

  private async readUnlocked(): Promise<UpdateCheckState> {
    try {
      const parsed: unknown = JSON.parse(
        await fs.promises.readFile(this.filePath, "utf8")
      );
      const version = readSchemaVersion(parsed);
      if (isNewerSchemaVersion(PERSISTED_STORES.UPDATE_CHECK, version)) {
        return {
          schemaVersion: version!,
          ...((parsed as object) ?? {}),
        } as UpdateCheckState;
      }
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      )
        return emptyState();
      const record = parsed as Partial<UpdateCheckState>;
      return {
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.UPDATE_CHECK],
        ...(typeof record.lastAutomaticAttemptAt === "number"
          ? { lastAutomaticAttemptAt: record.lastAutomaticAttemptAt }
          : {}),
        ...(record.lastSuccessfulCheck &&
        typeof record.lastSuccessfulCheck.checkedAt === "number" &&
        typeof record.lastSuccessfulCheck.version === "string" &&
        typeof record.lastSuccessfulCheck.nodeEngine === "string"
          ? { lastSuccessfulCheck: record.lastSuccessfulCheck }
          : {}),
        ...(record.consent &&
        typeof record.consent.answeredAt === "number" &&
        typeof record.consent.wordingVersion === "number"
          ? { consent: record.consent }
          : {}),
      };
    } catch {
      return emptyState();
    }
  }
}
