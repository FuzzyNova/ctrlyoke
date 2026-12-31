import * as crypto from "crypto";
import { NODE_ERROR_CODES } from "../types/DashboardConstants";
import { hasErrnoCode } from "./ErrorUtils";

/** Shared heartbeat cadence for process-owned coordination records. */
export const HEARTBEAT_INTERVAL_MS = 5_000;

/** A coordination record is reclaimable after this much heartbeat silence. */
export const STALE_HEARTBEAT_MS = 30_000;

/** Host identity passed by a server that is replacing its own process. */
export const REPLACED_HOST_INSTANCE_ID_ENV =
  "CTRLYOKE_REPLACED_HOST_INSTANCE_ID";

let replacedHostInstanceId: string | undefined;
let replacedHostInstanceIdRead = false;

/** Read the replaced host identity once and remove it before child processes start. */
export function takeReplacedHostInstanceId(
  environment: NodeJS.ProcessEnv = process.env
): string | undefined {
  if (replacedHostInstanceIdRead) return replacedHostInstanceId;
  replacedHostInstanceIdRead = true;
  const value = environment[REPLACED_HOST_INSTANCE_ID_ENV];
  delete environment[REPLACED_HOST_INSTANCE_ID_ENV];
  replacedHostInstanceId = parseReplacedHostInstanceId(value);
  return replacedHostInstanceId;
}

/** Validate the UUID written by ctrlyoke host identities. */
export function parseReplacedHostInstanceId(
  value: unknown
): string | undefined {
  if (typeof value !== "string") return undefined;
  const candidate = value.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    candidate
  )
    ? candidate
    : undefined;
}

/** Injectable process-liveness check used by coordination logic and tests. */
export type ProcessLivenessCheck = (pid: number) => boolean;

/** Generate a fresh token for an owner of a coordination record. */
export function generateOwnerToken(): string {
  return crypto.randomUUID();
}

/** Return whether a heartbeat has exceeded the shared staleness threshold. */
function isHeartbeatStale(lastHeartbeat: number, now = Date.now()): boolean {
  return now - lastHeartbeat > STALE_HEARTBEAT_MS;
}

/** Check process ownership without making a dead PID assumption. */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return hasErrnoCode(error, NODE_ERROR_CODES.EPERM);
  }
}

/** Shared stale-owner rule used by runner locks and execution leases. */
export function isOwnerStale(
  pid: number,
  lastHeartbeat: number,
  now = Date.now(),
  processLivenessCheck: ProcessLivenessCheck = isProcessAlive,
  ownerHostInstanceId?: string
): boolean {
  return (
    (pid === process.pid &&
      !!replacedHostInstanceId &&
      ownerHostInstanceId === replacedHostInstanceId) ||
    !processLivenessCheck(pid) ||
    isHeartbeatStale(lastHeartbeat, now)
  );
}
