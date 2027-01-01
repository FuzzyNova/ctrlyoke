# Terminal and harness programs that ignore signals outlive the host's shutdown

- **Found:** 2026-12-31 by the `process.execve` restart trials
  ([report](../../research/SERVER_EXECVE_RESTART_TRIALS.md))
- **Area:** `src/core/harness/PtyProcessManager.ts`
- **Resolution:** fixed in this commit

## Symptom

With a program that ignores SIGHUP and SIGTERM left in a dashboard terminal, `systemctl stop` on a
`ctrlyoke server` service takes about 90 seconds and leaves the unit `failed` (`Result=timeout`).
Without systemd, the program keeps running after the server exits. A harness that ignores the same
signals also stays running after its workflow is stopped by the shutdown.

## Steps to Reproduce

1. Run `ctrlyoke server` as a systemd service and open a dashboard terminal.
2. In it, run a program that ignores HUP and TERM.
3. Run `systemctl stop` on the service.

## Root Cause

Two separate gaps, both on macOS and Linux:

- `killPtyProcess` sends SIGTERM and schedules SIGKILL on an unreferenced timer
  (`KILL_ESCALATION_DELAY_MS`), then its caller calls `retireSession`, which removes the session from
  `sessions`. When the host exits before the timer fires, nothing sends SIGKILL, and `dispose()` no
  longer knows the session. This is the harness case.
- `dispose()` sends SIGKILL to the shell's process group only. An interactive shell runs each job in
  its own process group, so a foreground job that ignores the hangup survives. This is the terminal
  case.

## Suggested Fix

Track sessions whose process has not exited yet, and have shutdown send SIGKILL to them and to
their descendants, found before the shell is killed, because orphans move to PID 1. Phase 3 of
[the About tab and server update plan](../../implemented/ABOUT_TAB_AND_SERVER_UPDATE_PLAN.md) needs the
same tracking to close terminal descriptors before it replaces the process.
