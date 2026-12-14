import * as assert from "assert";
import { suite, test } from "mocha";
import type { CliEvent } from "../../types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  SUBAGENT_SPAWN_STATES,
} from "../../types/DashboardConstants";
import {
  assignSubagentOrdinals,
  formatSubagentHandle,
  formatSubagentShortHandle,
  resolveSubagentLabel,
  subagentGroupKey,
} from "../../utils/SubagentAttribution";

function spawn(
  id: string,
  children: { agentId: string; label?: string }[] = [],
  parent?: { parentToolCallId: string; agentId?: string }
): CliEvent {
  return {
    type: CLI_EVENT_TYPES.TOOL_CALL,
    timestamp: 0,
    data: {
      id,
      name: "task",
      parameters: {},
      subagentSpawn: {
        children: children.length ? children : undefined,
        state: SUBAGENT_SPAWN_STATES.RUNNING,
      },
    },
    subagent: parent,
  };
}

function text(parentToolCallId: string, agentId?: string): CliEvent {
  return {
    type: CLI_EVENT_TYPES.TEXT,
    timestamp: 0,
    data: { text: "x" },
    subagent: { parentToolCallId, agentId },
  };
}

const key = (parentToolCallId: string, agentId?: string): string =>
  subagentGroupKey({ parentToolCallId, agentId });

suite("SubagentAttribution", () => {
  suite("resolveSubagentLabel", () => {
    const attribution = {
      parentToolCallId: "spawn-12345",
      agentId: "agent-9876",
    };
    test("prefers the child label, then description, then agent type, then a short id", () => {
      assert.strictEqual(
        resolveSubagentLabel(attribution, {
          description: "Desc",
          agentType: "general-purpose",
          children: [{ agentId: "agent-9876", label: "Alpha" }],
          state: SUBAGENT_SPAWN_STATES.RUNNING,
        }),
        "Alpha"
      );
      assert.strictEqual(
        resolveSubagentLabel(attribution, {
          description: "Desc",
          agentType: "general-purpose",
          children: [{ agentId: "other", label: "Other" }],
          state: SUBAGENT_SPAWN_STATES.RUNNING,
        }),
        "Desc"
      );
      assert.strictEqual(
        resolveSubagentLabel(attribution, {
          agentType: "general-purpose",
          state: SUBAGENT_SPAWN_STATES.RUNNING,
        }),
        "general-purpose"
      );
      assert.strictEqual(
        resolveSubagentLabel(attribution, undefined),
        "agent-98"
      );
      assert.strictEqual(
        resolveSubagentLabel({ parentToolCallId: "spawn-12345" }, undefined),
        "spawn-12"
      );
    });
  });

  suite("assignSubagentOrdinals", () => {
    test("numbers sibling spawns in message order", () => {
      const ordinals = assignSubagentOrdinals([
        spawn("a"),
        text("a"),
        spawn("b"),
        spawn("c"),
      ]);
      assert.strictEqual(ordinals.get(key("a")), "1");
      assert.strictEqual(ordinals.get(key("b")), "2");
      assert.strictEqual(ordinals.get(key("c")), "3");
    });

    test("assigns childless spawns to their first attributed group in spawn order", () => {
      const ordinals = assignSubagentOrdinals([
        spawn("a"),
        spawn("b"),
        text("b", "journal"),
        text("a", "agent"),
      ]);
      assert.strictEqual(ordinals.get(key("a", "agent")), "1");
      assert.strictEqual(ordinals.get(key("b", "journal")), "2");
      assert.strictEqual(ordinals.has(key("a")), false);
      assert.strictEqual(ordinals.has(key("b")), false);
    });

    test("nests under an attributed childless spawn", () => {
      const ordinals = assignSubagentOrdinals([
        spawn("a"),
        spawn("nested", [], { parentToolCallId: "a", agentId: "journal" }),
        text("a", "journal"),
        text("nested", "child"),
      ]);
      assert.strictEqual(ordinals.get(key("a", "journal")), "1");
      assert.strictEqual(ordinals.get(key("nested", "child")), "1.1");
    });

    test("counts each child of a multi-child spawn as its own group", () => {
      const ordinals = assignSubagentOrdinals([
        spawn("a", [{ agentId: "x" }, { agentId: "y" }]),
        spawn("b"),
      ]);
      assert.strictEqual(ordinals.get(key("a", "x")), "1");
      assert.strictEqual(ordinals.get(key("a", "y")), "2");
      assert.strictEqual(ordinals.get(key("b")), "3");
    });

    test("gives nested children dotted ordinals", () => {
      const ordinals = assignSubagentOrdinals([
        spawn("a"),
        spawn("b"),
        spawn("c"),
        spawn("n1", [], { parentToolCallId: "c" }),
        spawn("n2", [], { parentToolCallId: "c" }),
      ]);
      assert.strictEqual(ordinals.get(key("c")), "3");
      assert.strictEqual(ordinals.get(key("n1")), "3.1");
      assert.strictEqual(ordinals.get(key("n2")), "3.2");
    });

    test("numbers a spawn call in call order even when its child's rows come first", () => {
      const ordinals = assignSubagentOrdinals([
        text("late", "z"),
        spawn("early"),
        spawn("late", [{ agentId: "z" }]),
      ]);
      assert.strictEqual(ordinals.get(key("early")), "1");
      assert.strictEqual(ordinals.get(key("late", "z")), "2");
    });

    test("numbers groups with no spawn call after the spawned ones", () => {
      const ordinals = assignSubagentOrdinals([text("ghost", "g"), spawn("a")]);
      assert.strictEqual(ordinals.get(key("a")), "1");
      assert.strictEqual(ordinals.get(key("ghost", "g")), "2");
    });

    test("ignores a repeated spawn event for the same call", () => {
      const ordinals = assignSubagentOrdinals([
        spawn("a"),
        spawn("a"),
        spawn("b"),
      ]);
      assert.strictEqual(ordinals.get(key("a")), "1");
      assert.strictEqual(ordinals.get(key("b")), "2");
    });
  });

  suite("handles", () => {
    test("formats the short and full handle", () => {
      assert.strictEqual(formatSubagentShortHandle("3.1"), "#3.1");
      assert.strictEqual(
        formatSubagentHandle({ stepIndex: 1 }, "3"),
        "Step 2 · #3"
      );
      assert.strictEqual(
        formatSubagentHandle({ passNumber: 1 }, "3"),
        "Final Step Pass 1 · #3"
      );
    });
  });
});
