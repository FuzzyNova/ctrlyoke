# Stopping the service during a server update can leave ctrlyoke unrunnable

- **Found:** 2026-12-31 by the self-update trials
- **Area:** `src/platform/ServerUpdateService.ts`, `src/utils/ServerUpdateInstaller.ts`
- **Resolution:** fixed in this commit

## Symptom

`systemctl stop` (or `restart`, or a reboot) while the update's `npm install -g` is running can leave
the global package half-installed: no `package.json` or no `bin/ctrlyoke` link, and a
`node_modules/.ctrlyoke-<suffix>` folder. The server does not start again, and the repair command
ctrlyoke prints fails with `npm error code ENOTEMPTY`. Deleting that folder by hand lets npm install
again.

## Steps to Reproduce

Debian 12 under systemd, Node 22.24.0, npm 10.9.9, user-owned prefix.

1. Start an update.
2. Run `systemctl stop` 0.8 to 1.0 s after it starts. Two of five delays (0.5 to 1.5 s) broke the
   install.

Not seen with `SIGTERM` to the server's PID alone (3 tries), or Ctrl+C in a plain terminal (4 tries).

## Root Cause

Inferred: npm runs in the service's cgroup, so systemd sends it `SIGTERM` together with the server,
while npm is moving the old package aside and unpacking the new one.

## Suggested Fix

Needs a design decision. One option: `KillMode=mixed` in the documented unit, plus a server shutdown
that waits for a running install before exiting (npm otherwise is killed when the server exits), with
a longer deadline than today's 5 s. Another: install somewhere else first and swap folders. Either
way, the repair command could remove `.ctrlyoke-*` leftovers.
