# Trials: replacing `ctrlyoke server` with `process.execve`

Run 2026-12-31 for phase 3 of
[the About tab and server update plan](../implemented/ABOUT_TAB_AND_SERVER_UPDATE_PLAN.md).
Statements under **Observed** were measured in these trials. **Inferred** marks conclusions drawn
from those measurements or from reading the code.

## Conclusion

`process.execve` is safe to build on for the process itself: the PID, port, service state, signal
handling, and terminal foreground all survived every successful replacement, including one after an
upgrade on disk. It is **not** safe to call right after today's `runtime.dispose()`. Four problems
have to be handled first:

1. **Terminal file descriptors leak.** node-pty's master descriptors have no close-on-exec flag. A
   terminal open at shutdown left its master in the new image, two more per replacement with two
   shells open, and script steps started later inherited all of them.
2. **Child processes survive, even when shutdown finishes in time.** A terminal program or fake
   harness that ignores signals, and a grandchild that started its own session, stayed running under
   the new server. A direct child that exits later stays a zombie.
3. **A shutdown that misses the deadline leaves nearly everything running**: shells with their
   programs, runs still recorded as `running`, and lock files naming the new server's own PID.
4. **A failed `execve` cannot be caught.** Node.js aborts (`SIGABRT`). With `Restart=no` the server
   stays down.

Killing the leftover descendants, **waiting for them to be reaped**, and closing the leftover
descriptors before `execve` removed problems 1 and 2 in a trial, except for a process that had
already detached from the server's process tree.

## Environment

| Item      | Version                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------- |
| Docker    | 29.10.1 on an arm64 Mac, Linux kernel 7.0.14-linuxkit, cgroup v2                                          |
| Container | Debian 12.15, systemd 252.39-1~deb12u2 as PID 1, not `--privileged`                                       |
| Node.js   | 22.24.0 (image, `/usr/local/bin/node`); 22.24.0 (npm 10.9.9) and 24.24.0 (npm 11.21.3) through nvm 0.40.3 |
| ctrlyoke  | 0.15.1 from npm; 0.15.0 upgraded to 0.15.1 in trials 4 and 5                                              |
| User      | `app`, a normal user; npm prefix `~/.npm-global`, or nvm                                                  |
| Harness   | A fake `claude` script. No real harness ran and no credentials were copied in.                            |

A preloaded script stood in for the future product code: on `SIGUSR2` it sends the server `SIGTERM`
(the real two-stage shutdown), intercepts the final `process.exit`, and calls `process.execve`. A
small WebSocket client sent the messages a dashboard tab sends. No browser was used.

## Results

"Before / after" is around one replacement. Descriptor count at idle is 29. Under systemd,
`NRestarts` stayed 0 and the unit stayed `active` in every successful replacement, and the port
answered `200` afterwards. The two sweep trials also closed the leftover descriptors.

| Trial                                        | PID before / after | Descriptors before / after | Processes left besides the server                        | Verdict                                            |
| -------------------------------------------- | ------------------ | -------------------------- | -------------------------------------------------------- | -------------------------------------------------- |
| 1. Script step and fake harness running      | 1049 / 1049        | 33 / 29                    | none                                                     | Pass; both runs saved as `stopped`, `hostShutdown` |
| 2. Four terminals                            | 1481 / 1481        | 33 / 33                    | `nohup` job, `setsid` job, a program ignoring HUP + TERM | **Fail**: 4 PTY masters leaked                     |
| 3a. Stubborn script and harness, in time     | 2324 / 2324        | 34 / 30                    | fake harness, `setsid` grandchild                        | **Fail**: survivors, then a zombie                 |
| 3b. `dispose()` misses the 5 s deadline      | 2825 / 2825        | 35 / 31                    | 2 shells and their programs, `setsid` grandchild         | **Fail**: runs still `running`                     |
| 4. nvm with systemd's `PATH`                 | n/a                | 29                         | none                                                     | Pass                                               |
| 5. 0.15.0 to 0.15.1 under the running server | 8243 / 8243        | not recorded               | not recorded                                             | Pass, with a new-UI-on-old-server window           |
| 6. Five replacements, trials 1 and 2 active  | 9145 throughout    | 31, 33, 35, 37, 39 after   | one more each round                                      | **Fail**: accumulates                              |
| 6 with descriptors closed first              | 10906 throughout   | 29 after every round       | one more each round                                      | Descriptors fixed; processes still accumulate      |
| 7. `SIGTERM`, `SIGINT`, and a plain terminal | same               | n/a                        | none                                                     | Pass                                               |
| Failed `execve`, `Restart=no`                | 14284 / none       | n/a                        | n/a                                                      | **Fail**: `status=6/ABRT`, unit `failed`           |
| Failed `execve`, `Restart=on-failure`        | 14450 / 14586      | n/a                        | n/a                                                      | systemd recovered it, `NRestarts=1`                |
| Sweep without waiting                        | 15676 / 15676      | 29 after                   | 1 zombie, detached `setsid` job                          | Partial                                            |
| Sweep, then wait for reaping                 | 16168 / 16168      | 29 after                   | detached `setsid` job only                               | Pass (waited 31 ms)                                |

## Details

### Workflows (trial 1)

**Observed.** Before: the server, `sleep 3000` (its own session), and the fake harness on `pts/0`.
After: only the server, no zombies, no `runner.json`. Both runs' `manifest.json` and
`workflow.ctrlyoke.json` parsed, with `executionState=stopped`, `terminalStatus=cancelled`, and
`cancelCause=hostShutdown`.

### Leaked PTY masters (trials 2 and 6)

**Observed.** `/proc/<pid>/fdinfo` showed `O_CLOEXEC` set on the server's sockets and **not** set on
its `/dev/pts/ptmx` descriptors. After one replacement with four terminals, the same four masters
(`tty-index` 0 to 3) were still open. Over five rounds with two shells each, `ptmx` descriptors after
replacement went 2, 4, 6, 8, 10. A script step started after round five listed ten of them as its own
descriptors 27 to 39. A shell opened after one leak did not inherit any.

A program that ignores HUP and TERM and prints every two seconds kept writing successfully after the
replacement (exit status 0). With the masters closed before `execve`, its next write failed
(status 1).

**Inferred.** `ptyManager.dispose()` kills the processes, but node-pty closes the descriptor
asynchronously and `execve` runs first. A real exit hides this because the kernel closes everything.
With a leaked master the terminal never hangs up, and a program that keeps printing will eventually
block on a full buffer instead of failing. In trial 1 the fake harness exited during the 500 ms
grace period, so its descriptor was closed in time.

### Survivors after a shutdown that finished (trials 2 and 3a)

**Observed.**

- Terminals: a foreground `sleep` in a shell died. A foreground program ignoring HUP and TERM, a
  `nohup` background job, and a `setsid` job survived, reparented to PID 1. A terminal whose own
  process ignored HUP and TERM was killed.
- The fake harness ignoring INT, HUP, and TERM **survived**, still a child of the server, with its
  PTY master still open. Its log shows the three signals arriving and nothing after. The shutdown
  took 0.5 s, well inside the deadline.
- When that harness process was later killed, it stayed `Zs [node] <defunct>` under the server for
  over 45 seconds, until `systemctl stop`.
- A script step's own shell that ignored TERM was gone; its `setsid` grandchild survived.
- Survivors held no listening socket, `/proc/locks` was empty, and the new server bound the same
  port.

**Inferred** (from `PtyProcessManager.killPtyProcess`): stopping a run sends HUP and TERM, moves the
session out of the live map, and schedules `SIGKILL` 3 s later on an unreferenced timer. The process
exits or is replaced before the timer fires, and `dispose()` no longer knows the session. The new
image never calls `wait` on children it did not start, hence the zombie.

**Observed, unrelated to `execve`:** a plain `systemctl stop` with a TERM-ignoring program left in a
terminal took 90 s, ended in `Result=timeout`, and left the unit `failed`. The same happened after a
replacement. systemd's `KillMode=control-group` did remove every survivor.

### Deadline passed (trial 3b)

No child could be made to hold `dispose()` open by itself: the workflow shutdown stops waiting after
1.5 s. So the hang was simulated by making `fs.promises.rename` never resolve, standing in for
storage that stops answering.

**Observed.** At 5.0 s the server printed `Shutdown timed out; runtime.dispose() is still pending…`
and exited with code 1, which the preload turned into `execve`. Afterwards both shells and their
programs were still running as children of the new server, with two masters still open. The `setsid`
grandchild survived. The script step's shell was gone. Both runs still said
`executionState=running`, and their `runner.json` named PID 2825, which is now the new server. A
second attempt showed `ctrlyoke status` reporting both as `alive` 15 to 17 s later. More than 30 s
after the first, it reported `stale (stale-heartbeat)`, with the state still `running`. A following
`systemctl stop` took 91 s because of the TERM-ignoring program.

**Inferred** (from `WorkflowLockInspector`): for those 30 s the new server itself classifies such a
lock as another host's active run with the same PID, because the PID is alive and only the host
instance ID differs.

### nvm (trial 4)

**Observed**, from inside a service whose unit set no `PATH`:

| Check                                          | Result                                                         |
| ---------------------------------------------- | -------------------------------------------------------------- |
| `PATH`                                         | `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin` |
| `process.execPath`                             | `~/.nvm/versions/node/v22.24.0/bin/node`                       |
| `npm` beside `execPath`                        | Present, a link to that version's `npm-cli.js`                 |
| That `npm root -g`, its folder first on `PATH` | The folder holding the running package                         |
| `npm` found on the unit's own `PATH`           | A different install: `/usr/local/lib/node_modules`             |

Replacements under this unit (trial 5) kept the same `execPath`.

### Newer version installed underneath (trial 5)

**Observed.** `npm install -g ctrlyoke@0.15.1` ran with the running Node.js folder first on `PATH`
while 0.15.0 served. The old process then:

- served the **new** `dashboard.js` and `style.css` immediately;
- opened its first terminal (node-pty had not been loaded before the install);
- completed a `matches` script step, which uses a worker script loaded from disk;
- started the fake harness (which calls no hooks, so the hook scripts were not exercised);
- logged no errors.

After `execve` the same PID ran with 0.15.1 on disk, served the same assets, opened a terminal, and
completed the regex step again. The two releases have the same file names. Between 0.14.0 and 0.15.1,
two hashed dashboard chunks were renamed.

**Inferred.** The new process is running 0.15.1: it was started from the replaced `cli.js`. An open
page from an older release can request a chunk that no longer exists. A node-pty version change was
not covered, since both releases pin the same one.

### Signals and terminal (trial 7)

**Observed.** Blocked, ignored, and caught signal masks were identical before and after. Under
systemd, `systemctl stop` and `SIGINT` both ended with `Result=success` and nothing left. In an
interactive Bash on a real pseudo-terminal, the server stayed the foreground process group with the
same parent. After Ctrl+C twice (the first printed the running-workflow confirmation) and after
`SIGTERM`, the shell prompt returned with `status=0` and the same terminal modes as before the server
started. A single `SIGINT` sent with `kill` printed the confirmation and left the server running,
which is what `SignalShutdown.ts` does for an interactive run.

### A failed `execve`

**Observed** on 22.24.0 and 24.24.0: with a missing or non-executable target, `process.execve` does
not throw. Node.js prints `process.execve failed with error code ENOENT` (or `EACCES`) and aborts
with status 134. No `catch` or `exit` handler runs.

**Inferred.** `nvm uninstall` of the running version, or anything else that removes
`process.execPath` between startup and the replacement, would end this way.

### Smaller observations

- Neither Node.js version printed an `ExperimentalWarning` for `execve`.
- The environment gained `UV_THREADPOOL_SIZE` after the first replacement and then stayed the same
  size. `PATH` did not grow.
- Started through the `~/.npm-global/bin/ctrlyoke` link, `process.argv[1]` is the link, not
  `out/cli.js`. Replacement through it worked. `NODE_OPTIONS` carried over and `execArgv` was empty.

## Recommendations for the later round

### (a) Build on `execve`

Keep it. The parent-process alternative is not needed. **Inferred:** it would fix the descriptor leak
and the zombies, because the child really exits, but detached and signal-ignoring processes would
still outlive it while the service stays active. It was not tried.

Put these in one "prepare to replace" step, shared with **Restart to finish updating**:

1. **Before `dispose()`**, record the server's descendants. Afterwards they are harder to find,
   because orphans move to PID 1.
2. **After `dispose()`**, `SIGKILL` those still alive (checking the start time, so a reused PID is
   safe), then wait, with a bound, until none is left for this process to reap. Without the wait, a
   zombie remained.
3. A process that detached earlier is invisible to a tree walk. Under systemd, the unit's own
   `cgroup.procs` lists it. Use that only after confirming the cgroup is the service's own: in a
   plain terminal it is the whole login session. Accepting these survivors is also reasonable.
4. **Close leftover PTY masters.** Best: have `PtyProcessManager` keep every session until node-pty
   reports its exit and its descriptor is closed. The trial's fallback, closing each
   `/proc/self/fd` entry that links to `ptmx`, works on Linux only. macOS needs its own check.

Fixing the pending `SIGKILL` escalation in shutdown would also help ordinary stops, where the 90 s
`systemctl stop` comes from.

### (b) When the shutdown deadline passes

Do not call `execve` as it stands. Run the same sweep and descriptor cleanup first, then replace:
the alternative, exiting, leaves a terminal-run server stopped, and a `Restart=no` service too. Say
in the log that the shutdown did not finish.

The runs will still read `running`. Treat a lock that carries the new server's own PID and a
different host instance ID as stale at startup, so it does not look active for 30 s.

The sweep was tried only after a shutdown that finished. **Test it on the timeout path.** If it cannot
be made to work there, exit non-zero instead and print the command to start the server again.

### (c) Preflight and arguments the plan is missing

- Immediately before shutting down, check that `process.execPath` is executable and that the entry
  script exists. A failed `execve` is fatal.
- Compare real paths for "`npm root -g` contains this package": `argv[1]` may be the `bin` link.
- Use the `npm` beside `process.execPath`. A `PATH` lookup found another install.
- Make the example systemd unit use `Restart=on-failure`, which recovered the aborted case.
- Refuse new terminals and runs once the replacement has started, so nothing spawns after the
  descendant list is taken.
- Restart right after the install, as planned: the old server serves the new dashboard at once.

## Not tried

- macOS with PTYs, x86-64, and nvm with a real harness. The plan's earlier macOS test opened no
  terminal.
- Real harnesses, their MCP servers, language servers, and managed worktrees.
- An open browser: page reload, service worker cache, unsent prompt text.
- The command-line rebuild (`--regenerate-token`, `--open`, released flags), HTTPS, and the license
  secret file.
- The sweep after a timed-out shutdown.

## Repeating the trials

Build the image and start systemd. The flags below let systemd run without `--privileged`.

```sh
docker build -t cy-execve-img .
docker run -d --name cy-execve-a --security-opt writable-cgroups=true --cap-add SYS_ADMIN \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined --cgroupns=private \
  --tmpfs /run --tmpfs /run/lock cy-execve-img
# afterwards
docker rm -f cy-execve-a && docker rmi cy-execve-img
```

`Dockerfile`:

```dockerfile
FROM node:22-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv procps lsof psmisc strace
RUN useradd -m -s /bin/bash app
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
```

Setup, as root in the container, with the files below copied to `/h` (workflows in `/h/flows`, the
fake CLI as `/h/claude`):

```sh
#!/bin/sh
set -e
H=/home/app
mkdir -p $H/bin $H/project/flows $H/.npm-global
cp /h/preload.js /h/drive.js $H/
cp /h/claude $H/bin/claude; chmod 755 $H/bin/claude
cp /h/flows/* $H/project/flows/
cp /h/cy.service /etc/systemd/system/cy.service
chown -R app:app $H
runuser -u app -- git -C $H/project init -q
runuser -u app -- sh -c 'HOME=/home/app npm config set prefix /home/app/.npm-global && cd /home/app && npm install -g ctrlyoke@0.15.1 2>&1 | tail -3'
systemctl daemon-reload
```

Copy `sweep.js`, `snap.sh`, `replace.sh`, and the trial scripts into `/home/app` as well.

`cy.service`:

```ini
[Unit]
Description=ctrlyoke server (execve trial)
[Service]
User=app
WorkingDirectory=/home/app/project
Environment=CTRLYOKE_SERVER_TOKEN=testtoken
Environment=PATH=/home/app/bin:/home/app/.npm-global/bin:/usr/local/bin:/usr/bin:/bin
Environment=SHELL=/bin/bash
ExecStart=/usr/local/bin/node --require /home/app/preload.js /home/app/.npm-global/lib/node_modules/ctrlyoke/out/cli.js server --port 3000 --strict-port
Restart=no
[Install]
WantedBy=multi-user.target
```

`preload.js`, the stand-in for the product code. Flag files in `/home/app` turn on the simulated
hang (`cy-hang`), failed `execve` (`cy-badexec`), descriptor cleanup (`cy-closeptmx`), sweep
(`cy-sweep`, containing `wait` or `nowait`), and the npm probe (`cy-probe`):

```js
"use strict";
// Test harness: after the server's own clean shutdown, replace the process.
const fs = require("node:fs");
const { isMainThread } = require("node:worker_threads");
if (isMainThread && process.argv.includes("server")) {
  const realExit = process.exit;
  let armed = false;
  const log = (m) =>
    fs.appendFileSync(
      "/home/app/cy-preload.log",
      `${new Date().toISOString()} pid=${process.pid} ${m}\n`
    );
  log(
    `boot execPath=${process.execPath} execArgv=${JSON.stringify(process.execArgv)} argv=${JSON.stringify(process.argv)} ppid=${process.ppid}`
  );
  if (fs.existsSync("/home/app/cy-probe")) {
    const path = require("node:path");
    const { execFileSync } = require("node:child_process");
    const dir = path.dirname(process.execPath);
    log(`PATH=${process.env.PATH}`);
    log(
      `beside execPath: npm=${fs.existsSync(path.join(dir, "npm"))} realpath=${fs.existsSync(path.join(dir, "npm")) ? fs.realpathSync(path.join(dir, "npm")) : "-"}`
    );
    log(
      `running package=${path.dirname(path.dirname(fs.realpathSync(process.argv[1])))}`
    );
    for (const [label, bin, PATH] of [
      [
        "npm beside execPath, its folder first on PATH",
        path.join(dir, "npm"),
        `${dir}:${process.env.PATH}`,
      ],
      ["'npm' looked up on the unit's own PATH", "npm", process.env.PATH],
    ]) {
      try {
        log(
          `${label}: root -g = ${execFileSync(bin, ["root", "-g"], { env: { ...process.env, PATH }, encoding: "utf8" }).trim()}`
        );
      } catch (e) {
        log(`${label}: ${e.message.split("\n")[0]}`);
      }
    }
  }
  let seen = [];
  const sweepMode = () => {
    try {
      return fs.readFileSync("/home/app/cy-sweep", "utf8").trim();
    } catch {
      return "";
    }
  };
  process.on("SIGUSR2", () => {
    armed = true;
    if (sweepMode()) seen = require("./sweep.js").descendants();
    // Optional: simulate storage that stops answering, so dispose() cannot finish.
    if (fs.existsSync("/home/app/cy-hang")) {
      fs.promises.rename = () => new Promise(() => {});
      log("fs.promises.rename now never resolves");
    }
    log("SIGUSR2: starting clean shutdown");
    process.kill(process.pid, "SIGTERM");
  });
  process.exit = (code) => {
    if (!armed) {
      log(`exit ${code}`);
      return realExit.call(process, code);
    }
    const st = fs
      .readFileSync("/proc/self/status", "utf8")
      .split("\n")
      .filter((l) => /^(Sig(Blk|Ign|Cgt)|Threads)/.test(l));
    log(`exit ${code} intercepted; ${st.join(" ").replace(/\t/g, "")}; execve`);
    const replace = () => {
      // Optional: the mitigation under test, closing leftover PTY masters first.
      if (fs.existsSync("/home/app/cy-closeptmx")) {
        for (const fd of fs.readdirSync("/proc/self/fd")) {
          try {
            if (/ptmx$/.test(fs.readlinkSync(`/proc/self/fd/${fd}`))) {
              fs.closeSync(Number(fd));
              log(`closed pty master fd ${fd}`);
            }
          } catch (e) {
            log(`fd ${fd}: ${e.code}`);
          }
        }
      }
      const args = [
        process.execPath,
        ...process.execArgv,
        ...process.argv.slice(1),
      ];
      // Optional: make execve fail, as if the Node.js binary had been removed.
      const bin = fs.existsSync("/home/app/cy-badexec")
        ? "/nonexistent/node"
        : process.execPath;
      process.execve(bin, args, process.env);
    };
    const mode = sweepMode();
    if (!mode) return replace();
    require("./sweep.js").sweep(seen, mode === "wait", replace, log);
  };
}
```

`sweep.js`:

```js
"use strict";
// Candidate mitigation: remember every descendant before shutdown, SIGKILL the
// ones still alive afterwards, and optionally wait for them to be reaped.
const fs = require("node:fs");
const stat = (pid) => {
  try {
    const s = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
    return { pid, state: f[0], ppid: Number(f[1]), start: f[19] };
  } catch {
    return undefined;
  }
};
exports.descendants = () => {
  const all = fs
    .readdirSync("/proc")
    .filter((n) => /^\d+$/.test(n))
    .map((n) => stat(Number(n)))
    .filter(Boolean);
  const found = [];
  const walk = (parent) =>
    all
      .filter((p) => p.ppid === parent)
      .forEach((p) => (found.push(p), walk(p.pid)));
  walk(process.pid);
  return found;
};
exports.sweep = (seen, wait, then, log) => {
  const same = (p) => {
    const now = stat(p.pid);
    return now && now.start === p.start ? now : undefined;
  };
  const alive = seen.filter((p) => same(p) && same(p).state !== "Z");
  for (const p of alive) {
    try {
      process.kill(p.pid, "SIGKILL");
    } catch {}
  }
  log(
    `sweep: ${seen.length} seen at start, SIGKILLed ${alive.length}, wait=${wait}`
  );
  if (!wait) return then();
  const began = Date.now();
  const poll = () => {
    // Done once nothing is left that this process still has to reap.
    const pending = seen.filter((p) => same(p) && same(p).ppid === process.pid);
    if (pending.length && Date.now() - began < 3000)
      return setTimeout(poll, 25);
    log(`sweep: waited ${Date.now() - began}ms, unreaped=${pending.length}`);
    then();
  };
  poll();
};
```

`drive.js`, the dashboard client:

```js
"use strict";
// Drives the dashboard WebSocket the way a browser tab does.
// usage: node drive.js <clientId> <action>...
//   run:<workflow file>   shell:<workflow file>:<command typed into it>   list
const [clientId, ...actions] = process.argv.slice(2);
const port = process.env.PORT || 3000;
const ws = new WebSocket(
  `ws://127.0.0.1:${port}/ws?token=testtoken&clientId=${clientId}`
);
const seen = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  for (const x of m.type === "batch" || Array.isArray(m.messages)
    ? m.messages
    : [m])
    seen.push(x);
};
const send = (m) => ws.send(JSON.stringify(m));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, what) {
  for (let i = 0; i < 100; i++) {
    const hit = seen.find(pred);
    if (hit) return hit;
    await sleep(100);
  }
  console.log(
    "timeout waiting for",
    what,
    [...new Set(seen.map((s) => s.type))].join(",")
  );
  process.exit(1);
}
ws.onerror = (e) => {
  console.log("ws error", e.message);
  process.exit(1);
};
ws.onopen = async () => {
  send({ type: "ready" });
  await sleep(1500);
  for (const action of actions) {
    const [verb, file, ...rest] = action.split(":");
    seen.length = 0;
    send({ type: "loadWorkflow", filePath: file });
    const loaded = await waitFor((m) => m.type === "runViewLoaded", "load");
    await sleep(1500);
    if (verb === "run") {
      send({
        type: "executeDraft",
        address: loaded.address,
        expectedDefinitionRevision: loaded.workingFile.definitionRevision,
        expectedDescriptorRevision:
          loaded.descriptorRevision ?? loaded.lineage?.descriptorRevision,
      });
      await sleep(5000);
      const t = seen.filter((m) => m.type === "terminalStarted");
      const errs = seen.filter((m) => /feedback|error/i.test(m.type));
      console.log(
        "ran",
        file,
        "terminals:",
        t.map((x) => x.sessionId),
        "errors:",
        JSON.stringify(errs).slice(0, 600)
      );
    } else if (verb === "shell") {
      const wf = (await waitFor((m) => m.workflowId, "workflowId")).workflowId;
      send({ type: "terminalSpawnShell", workflowId: wf });
      const started = await waitFor(
        (m) => m.type === "terminalStarted" && m.kind === "shell",
        "shell"
      );
      await sleep(1500);
      send({
        type: "terminalInput",
        workflowId: wf,
        sessionId: started.sessionId,
        data: rest.join(":") + "\r",
      });
      await sleep(1500);
      console.log(
        "shell",
        started.sessionId,
        "wf",
        wf,
        JSON.stringify(loaded.type)
      );
    }
  }
  ws.close();
  process.exit(0);
};
```

The fake harness. `/home/app/cy-stubborn-claude` makes it ignore signals:

```js
#!/usr/bin/env node
"use strict";
// Fake interactive harness CLI: answers version/help, otherwise stays open.
const fs = require("node:fs");
const a = process.argv.slice(2);
if (a.includes("--version") || a.includes("-v")) {
  console.log("2.1.358 (Claude Code)");
  process.exit(0);
}
if (a.includes("--help")) {
  console.log("Usage: claude [options] [prompt]");
  process.exit(0);
}
if (a.includes("-p") || a.includes("--print")) process.exit(1);
fs.appendFileSync(
  "/home/app/cy-claude.log",
  `pid=${process.pid} args=${JSON.stringify(a).slice(0, 300)}\n`
);
if (fs.existsSync("/home/app/cy-stubborn-claude"))
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(s, () =>
      fs.appendFileSync(
        "/home/app/cy-claude.log",
        `pid=${process.pid} ignored ${s}\n`
      )
    );
console.log("fake claude ready");
process.stdin.resume();
process.stdin.on("error", () => {});
setInterval(() => {}, 1000);
```

Workflows (`*.ctrlyoke.yaml`), one per block:

```yaml
name: script sleeper
harness: claude-cli
steps:
  - type: script
    name: long sleep
    executionMode: headless
    script: sleep 3000
```

```yaml
name: fake harness
harness: claude-cli
executionMode: interactive
steps:
  - prompt: say hello
```

```yaml
name: stubborn script
harness: claude-cli
steps:
  - type: script
    name: refuses to die
    executionMode: headless
    script: |
      trap '' TERM HUP INT
      setsid sh -c 'trap "" TERM HUP INT; exec sleep 62' >/dev/null 2>&1 &
      exec sleep 61
```

```yaml
name: regex check
harness: claude-cli
steps:
  - type: script
    name: regex
    executionMode: headless
    script: echo abc123
    compareSource: stdout
    operator: matches
    expected: "c1+2"
```

```yaml
name: fd probe
harness: claude-cli
steps:
  - type: script
    name: fds
    executionMode: headless
    script: ls -l /proc/$$/fd > /home/app/script.fds
```

`snap.sh`, the measurement:

```sh
#!/bin/sh
# run as root: PID, restarts, state, port, fds, processes of the unit's cgroup
U=${1:-cy.service}
P=$(systemctl show -p MainPID --value $U)
echo "MainPID=$P NRestarts=$(systemctl show -p NRestarts --value $U) state=$(systemctl show -p ActiveState --value $U)/$(systemctl show -p SubState --value $U)"
echo "http=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:${PORT:-3000}/?token=testtoken")"
if [ "$P" != 0 ]; then
  echo "fds=$(runuser -u app -- ls /proc/$P/fd | wc -l)"
  runuser -u app -- ls -l /proc/$P/fd | awk 'NR>1{print $NF}' | sed -E 's/\[[0-9]+\]/[N]/; s#/dev/pts/[0-9]+#/dev/pts/N#' | sort | uniq -c
fi
CG=/sys/fs/cgroup/system.slice/$U/cgroup.procs
if [ -f $CG ]; then
  echo "--- cgroup processes"
  ps -o pid,ppid,pgid,sid,stat,tty,args -p "$(tr '\n' ',' < $CG | sed 's/,$//')" | cut -c1-170
fi
echo "--- zombies / processes of user app"
ps -u app -o pid,ppid,stat,args | awk 'NR==1 || $3 ~ /Z/'
```

`replace.sh`, one replacement:

```sh
#!/bin/sh
# run as root: snapshot, ask the preload to shut down and execve, snapshot again
: > /home/app/cy-preload.log
echo "===== BEFORE"; sh /home/app/snap.sh
kill -USR2 "$(systemctl show -p MainPID --value cy)"
sleep "${1:-10}"
echo "===== AFTER"; sh /home/app/snap.sh
echo "--- preload log"; cut -c1-260 /home/app/cy-preload.log
```

Trials 1, 2, and 6 together. Run as root with `leak` or `close`:

```sh
#!/bin/sh
# run as root: $1 = leak|close. Five replacements, each with trials 1 and 2 active.
systemctl reset-failed cy 2>/dev/null; rm -rf /home/app/.ctrlyoke/projects/*/.runs; systemctl restart cy; sleep 7
cd /home/app; rm -f cy-closeptmx cy-stubborn-claude
[ "$1" = close ] && touch cy-closeptmx
P=/home/app/project/flows
run() { runuser -u app -- env HOME=/home/app node drive.js "$@" >/dev/null; }
count() {
  M=$(systemctl show -p MainPID --value cy)
  echo "$1: pid=$M NRestarts=$(systemctl show -p NRestarts --value cy) state=$(systemctl show -p ActiveState --value cy) http=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:3000/?token=testtoken") fds=$(runuser -u app -- ls /proc/$M/fd | wc -l) ptmx=$(runuser -u app -- ls -l /proc/$M/fd | grep -c ptmx) others_in_cgroup=$(($(wc -l < /sys/fs/cgroup/system.slice/cy.service/cgroup.procs)-1)) zombies=$(ps -u app -o stat= | grep -c Z)"
}
count "idle   "
for i in 1 2 3 4 5; do
  run a$i run:$P/script.ctrlyoke.yaml
  run b$i run:$P/harness.ctrlyoke.yaml
  run c$i "shell:$P/script.ctrlyoke.yaml:sleep 4000"
  run d$i "shell:$P/script.ctrlyoke.yaml:sh -c 'trap \"\" HUP TERM; exec sleep 4001'"
  count "r$i before"
  kill -USR2 "$(systemctl show -p MainPID --value cy)"; sleep 10
  count "r$i after "
done
run p run:$P/fdprobe.ctrlyoke.yaml; sleep 2
echo "fds inherited by a script step started after round 5:"; awk 'NR>1{print $(NF-2), $NF}' script.fds | tr '\n' ' '; echo
rm -f cy-closeptmx
S=$(date +%s); systemctl stop cy; echo "stop took $(( $(date +%s)-S ))s, Result=$(systemctl show -p Result --value cy), left for user app: $(ps -u app -o pid= | wc -l)"
```

The deadline trial (3b):

```sh
#!/bin/sh
# run as root: stubborn script, harness, one ordinary and one stubborn terminal; dispose() is made to hang
systemctl reset-failed cy 2>/dev/null; systemctl restart cy; sleep 6
cd /home/app; rm -f cy-claude.log cy-stubborn-claude
W=/home/app/project/flows/script.ctrlyoke.yaml
run() { runuser -u app -- env HOME=/home/app node drive.js "$@" | cut -c1-160; }
run c1 run:/home/app/project/flows/stubborn.ctrlyoke.yaml
run c2 run:/home/app/project/flows/harness.ctrlyoke.yaml
run t1 "shell:$W:sleep 4000"
run t2 "shell:$W:sh -c 'trap \"\" HUP TERM; exec sleep 4001'"
touch cy-hang
sh replace.sh 14
rm cy-hang
```

For trial 3a, run the `stubborn` and `harness` workflows with `cy-stubborn-claude` present and call
`replace.sh`. For trials 4 and 5, install nvm as `app`, point `ExecStart` at that version's `node`
and `cli.js`, leave `PATH` unset, then run
`npm install -g ctrlyoke@0.15.1` over 0.15.0 and call `replace.sh`. For trial 7, start the server
from `bash -i` under Python's `pty.fork()`, compare `/proc/<pid>/stat` and `termios.tcgetattr`
around a `SIGUSR2`, then send Ctrl+C or a signal.
