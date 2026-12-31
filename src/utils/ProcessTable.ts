import { spawnSync } from "child_process";
import * as fs from "fs";

/** One running process, as far as shutdown cleanup needs to know it. */
export interface ProcessTableEntry {
  pid: number;
  ppid: number;
  pgid: number;
  /** Controlling terminal, or undefined for a process without one. */
  tty?: string;
  /** Opaque; tells a process apart from a later one that reuses its pid. */
  startTime: string;
}

const PS_TIMEOUT_MS = 2000;
const PS_MAX_BUFFER_BYTES = 8 * 1024 * 1024;

/** Parse one `/proc/<pid>/stat` line. */
function parseProcStat(
  pid: number,
  stat: string
): ProcessTableEntry | undefined {
  // The command name is in parentheses and may itself contain spaces or ")".
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const [, ppid, pgid, , ttyNr] = fields;
  const startTime = fields[19];
  if (!startTime) return undefined;
  return {
    pid,
    ppid: Number(ppid),
    pgid: Number(pgid),
    ...(ttyNr !== "0" ? { tty: ttyNr } : {}),
    startTime,
  };
}

function readProcFs(): ProcessTableEntry[] {
  const entries: ProcessTableEntry[] = [];
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const entry = parseProcStat(
        Number(name),
        fs.readFileSync(`/proc/${name}/stat`, "utf8")
      );
      if (entry) entries.push(entry);
    } catch {
      // Exited while the table was being read.
    }
  }
  return entries;
}

/** Parse `ps -o pid=,ppid=,pgid=,tty=,lstart=` output. */
export function parsePsOutput(output: string): ProcessTableEntry[] {
  const entries: ProcessTableEntry[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const [, pid, ppid, pgid, tty, startTime] = match;
    entries.push({
      pid: Number(pid),
      ppid: Number(ppid),
      pgid: Number(pgid),
      ...(tty.startsWith("?") ? {} : { tty }),
      startTime,
    });
  }
  return entries;
}

/**
 * Snapshot every process on a POSIX host. Synchronous so that a `dispose()` can
 * use it. Linux reads procfs, which needs no `ps` binary. Throws when the table
 * cannot be read.
 */
export function readProcessTable(): ProcessTableEntry[] {
  if (process.platform === "linux") return readProcFs();
  const ps = spawnSync(
    "/bin/ps",
    ["-A", "-o", "pid=,ppid=,pgid=,tty=,lstart="],
    {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      timeout: PS_TIMEOUT_MS,
      maxBuffer: PS_MAX_BUFFER_BYTES,
      stdio: ["ignore", "pipe", "ignore"],
    }
  );
  if (ps.error) throw ps.error;
  if (ps.status !== 0) {
    throw new Error(`ps exited with ${ps.signal ?? ps.status}`);
  }
  // `ps` lists itself, as a child of ours that is gone before anyone reads it.
  return parsePsOutput(ps.stdout).filter((entry) => entry.pid !== ps.pid);
}

function childrenByParent(
  table: readonly ProcessTableEntry[]
): Map<number, ProcessTableEntry[]> {
  const children = new Map<number, ProcessTableEntry[]>();
  for (const entry of table) {
    const siblings = children.get(entry.ppid);
    if (siblings) siblings.push(entry);
    else children.set(entry.ppid, [entry]);
  }
  return children;
}

export interface PtyProcessSelection {
  /** Process groups that are still the PTYs' own, safe to signal as a group. */
  groupIds: number[];
  /** Processes to signal one by one, including those in other groups. */
  processes: ProcessTableEntry[];
}

/**
 * Pick the processes in `table` that belong to the PTYs whose leading processes
 * are `rootPids`: their process groups, their descendants, and whatever else is
 * on their terminals. `recorded` holds processes picked from an earlier table,
 * which may have been reparented since. Nothing whose pid was reused is picked,
 * nor is `selfPid` or anything in its process group.
 */
export function selectPtyProcesses(
  table: readonly ProcessTableEntry[],
  rootPids: Iterable<number>,
  recorded: readonly ProcessTableEntry[],
  selfPid: number = process.pid
): PtyProcessSelection {
  const byPid = new Map(table.map((entry) => [entry.pid, entry]));
  const self = byPid.get(selfPid);
  const groupIds = new Set<number>();
  const terminals = new Set<string>();

  for (const rootPid of rootPids) {
    if (rootPid <= 1 || rootPid === selfPid || rootPid === self?.pgid) continue;
    const leader = byPid.get(rootPid);
    // A PTY process is our child and leads its own group. Once it is gone, its
    // pid cannot be reused while the group still has members.
    if (leader && (leader.ppid !== selfPid || leader.pgid !== rootPid)) {
      continue;
    }
    groupIds.add(rootPid);
    if (leader?.tty && leader.tty !== self?.tty) terminals.add(leader.tty);
  }

  const stillRecorded = new Set(
    recorded
      .filter((entry) => byPid.get(entry.pid)?.startTime === entry.startTime)
      .map((entry) => entry.pid)
  );
  const children = childrenByParent(table);

  const queue = table.filter(
    (entry) =>
      groupIds.has(entry.pgid) ||
      stillRecorded.has(entry.pid) ||
      (entry.tty !== undefined && terminals.has(entry.tty))
  );
  const picked = new Map<number, ProcessTableEntry>();
  for (let next = queue.pop(); next; next = queue.pop()) {
    const isOwn =
      next.pid <= 1 || next.pid === selfPid || next.pgid === self?.pgid;
    if (isOwn || picked.has(next.pid)) continue;
    picked.set(next.pid, next);
    queue.push(...(children.get(next.pid) ?? []));
  }

  return { groupIds: [...groupIds], processes: [...picked.values()] };
}

/**
 * Every process in `table` descended from `selfPid`, whatever its process group
 * or terminal. `recorded` holds descendants picked from an earlier table: those
 * still running are included with their own descendants, although they may have
 * been reparented since. Nothing whose pid was reused is picked, and neither is
 * `selfPid` or any of its ancestors.
 */
export function selectDescendants(
  table: readonly ProcessTableEntry[],
  recorded: readonly ProcessTableEntry[],
  selfPid: number = process.pid
): ProcessTableEntry[] {
  const byPid = new Map(table.map((entry) => [entry.pid, entry]));
  const children = childrenByParent(table);
  const excluded = new Set([selfPid]);
  for (
    let parent = byPid.get(selfPid)?.ppid;
    parent !== undefined && !excluded.has(parent);
    parent = byPid.get(parent)?.ppid
  ) {
    excluded.add(parent);
  }
  const queue = [...(children.get(selfPid) ?? [])];
  for (const entry of recorded) {
    const current = byPid.get(entry.pid);
    if (current?.startTime === entry.startTime) queue.push(current);
  }
  const picked = new Map<number, ProcessTableEntry>();
  for (let next = queue.pop(); next; next = queue.pop()) {
    if (next.pid <= 1 || excluded.has(next.pid) || picked.has(next.pid)) {
      continue;
    }
    picked.set(next.pid, next);
    queue.push(...(children.get(next.pid) ?? []));
  }
  return [...picked.values()];
}
