/**
 * Refuses new work once this process has begun replacing itself: anything
 * started then would outlive the replacement, or be killed by it at once.
 *
 * Checked where every start goes through: `PtyProcessManager.spawnPty` (every
 * terminal), `CliProcessManager` (every headless or inherited-stdio harness
 * and script), and `WorkflowInstance`'s start, resume, and continue entry
 * points, so a run is refused before it changes anything on disk.
 *
 * Process-wide, because the whole process is replaced. It never reopens in
 * production: a replacement ends in the new process image or in an exit.
 */

export const PROCESS_REPLACING_MESSAGE =
  "ctrlyoke is restarting, so it can't start new runs or terminals. Try again when it is back.";

export class ProcessReplacingError extends Error {
  constructor() {
    super(PROCESS_REPLACING_MESSAGE);
    this.name = "ProcessReplacingError";
  }
}

let refusing = false;

export function refuseNewWork(): void {
  refusing = true;
}

/** Reopens the gate (tests only). */
export function allowNewWork(): void {
  refusing = false;
}

export function assertNewWorkAllowed(): void {
  if (refusing) throw new ProcessReplacingError();
}
