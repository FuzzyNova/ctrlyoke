import * as assert from "assert";
import { suite, test } from "mocha";
import {
  parsePsOutput,
  readProcessTable,
  selectDescendants,
  selectPtyProcesses,
  type ProcessTableEntry,
} from "../../utils/ProcessTable";

const SELF = 100;
const ROOT = 200;

function entry(
  pid: number,
  ppid: number,
  pgid = pid,
  tty?: string
): ProcessTableEntry {
  return { pid, ppid, pgid, ...(tty ? { tty } : {}), startTime: "t0" };
}

suite("ProcessTable", () => {
  const pids = (table: ProcessTableEntry[], roots = [ROOT]) =>
    selectPtyProcesses(table, roots, [], SELF)
      .processes.map(({ pid }) => pid)
      .sort((a, b) => a - b);

  test("parses ps output, with and without a terminal", () => {
    const output = [
      "    1     0     1 ??       Thu Dec 31 09:00:00 2026    ",
      "  200   100   200 ttys003  Thu Dec 31 21:00:05 2026",
      "",
    ].join("\n");
    assert.deepStrictEqual(parsePsOutput(output), [
      { pid: 1, ppid: 0, pgid: 1, startTime: "Thu Dec 31 09:00:00 2026" },
      {
        pid: 200,
        ppid: 100,
        pgid: 200,
        tty: "ttys003",
        startTime: "Thu Dec 31 21:00:05 2026",
      },
    ]);
  });

  test("picks a PTY's group, descendants, and terminal", () => {
    const table = [
      entry(SELF, 1),
      entry(ROOT, SELF, ROOT, "pts1"),
      // A foreground job, and a child of it that left the terminal.
      entry(201, ROOT, 201, "pts1"),
      entry(202, 201),
      // Reparented, but still on the PTY.
      entry(203, 1, 203, "pts1"),
      // Unrelated.
      entry(300, 1, 300, "pts2"),
      entry(301, SELF),
    ];
    assert.deepStrictEqual(pids(table), [ROOT, 201, 202, 203]);
  });

  test("never picks its own process, group, or terminal", () => {
    const table = [
      entry(SELF, 1, 90, "pts0"),
      entry(90, 1, 90, "pts0"),
      // Claims to be a PTY, but shares ctrlyoke's terminal.
      entry(ROOT, SELF, ROOT, "pts0"),
    ];
    assert.deepStrictEqual(pids(table, [ROOT, SELF, 90, 1]), [ROOT]);
  });

  test("ignores a root pid that is not a PTY process of ours", () => {
    for (const reused of [entry(ROOT, 1), entry(ROOT, SELF, SELF)]) {
      const table = [entry(SELF, 1), reused, entry(201, ROOT)];
      assert.deepStrictEqual(selectPtyProcesses(table, [ROOT], [], SELF), {
        groupIds: [],
        processes: [],
      });
    }
  });

  (process.platform === "win32" ? test.skip : test)(
    "reads this process from the host",
    () => {
      const own = readProcessTable().find(({ pid }) => pid === process.pid);
      assert.strictEqual(own?.ppid, process.ppid);
      assert.ok(own.startTime);
    }
  );

  test("picks every descendant, whatever its group, but no ancestor", () => {
    const table = [
      entry(1, 0),
      entry(50, 1),
      entry(SELF, 50, 50),
      entry(200, SELF, 50),
      entry(201, 200, 201, "ttys001"),
      entry(300, 1),
      entry(900, 50, 50),
    ];
    const recorded = [
      entry(300, SELF),
      entry(50, 1),
      { ...entry(900, SELF), startTime: "earlier" },
    ];
    assert.deepStrictEqual(
      selectDescendants(table, recorded, SELF)
        .map(({ pid }) => pid)
        .sort((a, b) => a - b),
      [200, 201, 300]
    );
  });
});
