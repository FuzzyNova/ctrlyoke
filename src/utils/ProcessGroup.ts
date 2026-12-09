/**
 * Whether `pid` can safely name a process group to signal as `-pid`.
 * `kill(-1)` signals every process the user owns and `kill(-0)` our own group,
 * so a fake or missing pid (test doubles report `pid = 1`) would take down the
 * whole desktop session; signalling our own pid's group would kill the host.
 */
function isSignallableProcessGroup(pid: number): boolean {
  return Number.isInteger(pid) && pid > 1 && pid !== process.pid;
}

/**
 * Signal a POSIX process group, treating an already-exited group as success.
 * A pid that fails `isSignallableProcessGroup` is ignored, never signalled.
 */
export function signalProcessGroup(
  pid: number,
  signal: NodeJS.Signals,
  signalProcess: (pid: number, signal: NodeJS.Signals) => void = (groupPid, groupSignal) => {
    process.kill(groupPid, groupSignal);
  }
): void {
  if (!isSignallableProcessGroup(pid)) return;
  try {
    signalProcess(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}
