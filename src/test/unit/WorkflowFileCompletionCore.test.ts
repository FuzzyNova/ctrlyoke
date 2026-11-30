import * as assert from "assert";
import { parse as parseJsonc, type ParseError } from "jsonc-parser";
import { suite, test } from "mocha";
import { parseDocument } from "yaml";
import {
  getWorkflowLocation,
  parseWorkflowDocumentRoot,
} from "../../completions/WorkflowDocumentLocation";
import {
  formatWorkflowFilePathInsert,
  getWorkflowFileCompletions,
  type WorkflowFileCompletions,
  type WorkflowModelOption,
  type WorkflowValueDataSource,
} from "../../completions/WorkflowFileCompletionCore";
import { getWorkflowPropertySnippet } from "../../completions/WorkflowPropertySnippets";
import {
  CTRLYOKE_FILE_KINDS,
  HARNESS_IDS,
  WORKFLOW_OBJECT_KINDS,
  type WorkflowFileKind,
} from "../../types/DashboardConstants";
import { escapeJsonStringFragment } from "../../utils/JsonStringEscape";

const { WORKFLOW_YAML, WORKFLOW_JSON, PROMPT_MARKDOWN } = CTRLYOKE_FILE_KINDS;

class StubData implements WorkflowValueDataSource {
  modelRequests: string[] = [];
  constructor(
    private readonly models: Record<string, WorkflowModelOption[]> = {
      [HARNESS_IDS.CLAUDE_CLI]: [{ id: "claude-sonnet", label: "Sonnet" }],
      [HARNESS_IDS.CODEX_CLI]: [{ id: "gpt-codex" }],
    },
    private readonly defaultHarness: string | null = HARNESS_IDS.CODEX_CLI
  ) {}
  getModels(harness: string): readonly WorkflowModelOption[] {
    this.modelRequests.push(harness);
    return this.models[harness] ?? [];
  }
  getAgents(): readonly string[] {
    return ["reviewer"];
  }
  getSkills(): readonly string[] {
    return ["alpha", "beta"];
  }
  getMcpServers(): readonly string[] {
    return ["github"];
  }
  getSecretNames(): readonly string[] {
    return ["API_TOKEN"];
  }
  getDefaultHarness(): string | undefined {
    return this.defaultHarness ?? undefined;
  }
}

/** `§` marks the cursor. */
function complete(
  marked: string,
  kind: WorkflowFileKind = WORKFLOW_YAML,
  data: WorkflowValueDataSource = new StubData()
): WorkflowFileCompletions & { text: string } {
  const offset = marked.indexOf("§");
  assert.ok(offset >= 0, "fixture needs a § cursor marker");
  const text = marked.slice(0, offset) + marked.slice(offset + 1);
  const result = getWorkflowFileCompletions({
    text,
    offset,
    location: getWorkflowLocation(text, offset, kind),
    documentRoot: parseWorkflowDocumentRoot(text, kind),
    data,
  });
  return { ...result, text };
}

const labels = (result: WorkflowFileCompletions): string[] =>
  result.items.map((item) => item.label);

suite("WorkflowFileCompletionCore: keys", () => {
  test("a prompt step offers prompt keys, minus those present and forbidden", () => {
    const result = complete("steps:\n  - prompt: hi\n    §\n");
    const keys = labels(result);
    assert.ok(keys.includes("harness"));
    assert.ok(keys.includes("endCondition"));
    assert.ok(!keys.includes("prompt"), "already present");
    assert.ok(!keys.includes("script"), "a script step key");
    assert.ok(!keys.includes("worktree"), "forbidden on a step");
    assert.ok(!keys.includes("maxSteps"), "forbidden on a step");
  });

  test("a script step offers script keys only", () => {
    const keys = labels(complete("steps:\n  - type: script\n    §\n"));
    assert.ok(keys.includes("script"));
    assert.ok(keys.includes("compareSource"));
    assert.ok(!keys.includes("prompt"));
  });

  test("a new empty step item offers prompt, script and parallel keys", () => {
    const keys = labels(complete("steps:\n  - §\n"));
    assert.ok(keys.includes("prompt"));
    assert.ok(keys.includes("script"));
    assert.ok(keys.includes("parallel"), "a group is a valid item");
  });

  test("a new item in a parallel group does not offer nested parallel", () => {
    const keys = labels(complete("steps:\n  - parallel:\n      - §\n"));
    assert.ok(keys.includes("prompt"));
    assert.ok(keys.includes("script"));
    assert.ok(!keys.includes("parallel"), "groups cannot nest");
  });

  test("a step with a name but no prompt or script is still undecided", () => {
    const keys = labels(complete("steps:\n  - name: x\n    §\n"));
    assert.ok(keys.includes("prompt"));
    assert.ok(keys.includes("script"));
    assert.ok(!keys.includes("name"));
  });

  test("a step that already chose a prompt does not offer script keys", () => {
    const keys = labels(complete("steps:\n  - prompt: hi\n    §\n"));
    assert.ok(!keys.includes("compareSource"));
  });

  test("the root of a multi-step workflow hides single-step keys", () => {
    const keys = labels(complete("steps:\n  - prompt: hi\n§\n"));
    assert.ok(keys.includes("finalStep"));
    assert.ok(keys.includes("worktree"));
    assert.ok(!keys.includes("steps"), "already present");
    assert.ok(!keys.includes("prompt"));
    assert.ok(!keys.includes("script"));
    assert.ok(!keys.includes("compareSource"));
  });

  test("the root of a single-step prompt workflow hides steps", () => {
    const keys = labels(complete("prompt: hi\n§\n"));
    assert.ok(keys.includes("harness"));
    assert.ok(!keys.includes("steps"));
    assert.ok(!keys.includes("finalStep"));
    assert.ok(!keys.includes("compareSource"));
  });

  test("the root of a single-step script workflow hides steps and prompt", () => {
    const keys = labels(complete("type: script\n§\n"));
    assert.ok(keys.includes("script"));
    assert.ok(keys.includes("worktree"));
    assert.ok(!keys.includes("steps"));
    assert.ok(!keys.includes("prompt"));
    // rootScriptStep rejects prompt-only keys (unevaluatedProperties: false).
    for (const key of ["harness", "model", "agent", "sessionId"]) {
      assert.ok(!keys.includes(key), `script root must not offer ${key}`);
    }
  });

  test("a removed key (returns) is never offered", () => {
    assert.ok(
      !labels(complete("steps:\n  - type: script\n    §\n")).includes("returns")
    );
  });

  test("completing an existing key replaces only the key, keeping its colon", () => {
    const yaml = complete("steps:\n  - prompt: hi\n    harn§ess: claude-cli\n");
    assert.strictEqual(
      yaml.items.find((item) => item.label === "harness")?.insertText,
      "harness"
    );
    const json = complete(
      '{ "steps": [ { "prompt": "x", "harn§ess": "claude-cli" } ] }',
      WORKFLOW_JSON
    );
    assert.strictEqual(
      json.items.find((item) => item.label === "harness")?.insertText,
      '"harness"'
    );
  });

  test("an empty root offers both shapes", () => {
    const keys = labels(complete("§\n"));
    for (const key of ["prompt", "script", "steps", "finalStep"]) {
      assert.ok(keys.includes(key), key);
    }
  });

  test("the first key under a new nested object comes from that object", () => {
    const keys = labels(
      complete("steps:\n  - prompt: hi\n    endCondition:\n      §\n")
    );
    assert.ok(keys.includes("retryPrompt"));
    assert.ok(keys.includes("onFail"));
    assert.ok(!keys.includes("harness"));
  });

  test("key items re-indent multi-line inserts to the key's column", () => {
    const result = complete("steps:\n  - prompt: hi\n    sk§\n");
    const skills = result.items.find((item) => item.label === "skills");
    assert.strictEqual(skills?.insertText, "skills:\n      - ");
    assert.strictEqual(
      result.text.slice(result.replaceRange.start, result.replaceRange.end),
      "sk"
    );
  });

  test("a key after a dash is indented past the dash", () => {
    const result = complete("steps:\n  - sk§\n");
    const skills = result.items.find((item) => item.label === "skills");
    assert.strictEqual(skills?.insertText, "skills:\n      - ");
  });

  test("hooks insert a list item with its required keys", () => {
    const result = complete("steps:\n  - prompt: hi\n    §\n");
    const hooks = result.items.find((item) => item.label === "hooks");
    assert.strictEqual(
      hooks?.insertText,
      "hooks:\n      - event: stop\n        command: "
    );
  });

  test("onPass details come from the owning object's actions", () => {
    const detailOf = (marked: string) =>
      complete(marked).items.find((item) => item.label === "onPass")?.detail;
    assert.strictEqual(
      detailOf("steps:\n  - prompt: hi\n    endCondition:\n      §\n"),
      "continue | retry | stopWorkflow"
    );
    assert.strictEqual(
      detailOf("steps:\n  - prompt: hi\n    preCondition:\n      §\n"),
      "continue | skipPrompt | stopWorkflow"
    );
    assert.strictEqual(
      detailOf("steps:\n  - type: script\n    §\n"),
      "continue | stopWorkflow"
    );
  });

  test("script means a different thing in each object", () => {
    const detail = (kind: WorkflowObjectKindKey) =>
      getWorkflowPropertySnippet(WORKFLOW_OBJECT_KINDS[kind], "script").detail;
    assert.notStrictEqual(detail("END_CONDITION"), detail("PRE_CONDITION"));
    assert.notStrictEqual(detail("END_CONDITION"), detail("SCRIPT_STEP"));
  });

  test("documentation prefers the schema's description", () => {
    const agent = complete("steps:\n  - prompt: hi\n    §\n").items.find(
      (item) => item.label === "agent"
    );
    assert.ok(agent?.documentation?.includes("agent name"));
  });

  test("JSON keys insert a quoted key and replace any quotes already typed", () => {
    const open = complete(
      '{ "steps": [ { "prompt": "x", § } ] }',
      WORKFLOW_JSON
    );
    assert.strictEqual(
      open.items.find((item) => item.label === "harness")?.insertText,
      '"harness": '
    );
    const quoted = complete(
      '{ "steps": [ { "prompt": "x", "ha§" } ] }',
      WORKFLOW_JSON
    );
    assert.strictEqual(
      quoted.items.find((item) => item.label === "harness")?.insertText,
      '"harness": '
    );
    assert.strictEqual(
      quoted.text.slice(quoted.replaceRange.start, quoted.replaceRange.end),
      '"ha"'
    );
  });

  test(".prompt.md frontmatter offers only the keys ctrlyoke reads", () => {
    const keys = labels(complete("---\n§\n---\nBody", PROMPT_MARKDOWN));
    assert.deepStrictEqual(keys, ["schemaVersion", "name", "description"]);
  });

  test("prompt text, script text and comments get no items", () => {
    assert.deepStrictEqual(
      complete("steps:\n  - prompt: |\n      Fix §it\n").items,
      []
    );
    assert.deepStrictEqual(
      complete("steps:\n  - prompt: hi # note §\n").items,
      []
    );
  });
});

type WorkflowObjectKindKey = keyof typeof WORKFLOW_OBJECT_KINDS;

suite("WorkflowFileCompletionCore: values", () => {
  test("enum values come from the outline, marking the default", () => {
    const result = complete("steps:\n  - prompt: hi\n    executionMode: §\n");
    assert.deepStrictEqual(labels(result), ["interactive", "headless"]);
  });

  test("a boolean key offers true and false", () => {
    assert.deepStrictEqual(
      labels(complete("steps:\n  - prompt: hi\n    resumeSession: §\n")),
      ["true", "false"]
    );
  });

  test("harness offers every harness", () => {
    assert.deepStrictEqual(
      labels(complete("steps:\n  - prompt: hi\n    harness: §\n")).sort(),
      Object.values(HARNESS_IDS).sort()
    );
  });

  test("model comes from the step's own harness", () => {
    const data = new StubData();
    const result = complete(
      "harness: codex-cli\nsteps:\n  - prompt: hi\n    harness: claude-cli\n    model: §\n",
      WORKFLOW_YAML,
      data
    );
    assert.deepStrictEqual(labels(result), ["none", "claude-sonnet"]);
    assert.deepStrictEqual(data.modelRequests, [HARNESS_IDS.CLAUDE_CLI]);
  });

  test("model falls back to the workflow harness, then the default harness", () => {
    const workflow = complete(
      "harness: claude-cli\nsteps:\n  - prompt: hi\n    model: §\n"
    );
    assert.deepStrictEqual(labels(workflow), ["none", "claude-sonnet"]);
    const fallback = complete("steps:\n  - prompt: hi\n    model: §\n");
    assert.deepStrictEqual(labels(fallback), ["none", "gpt-codex"]);
  });

  test("model offers no list when no harness resolves", () => {
    const data = new StubData({}, null);
    const result = complete(
      "steps:\n  - prompt: hi\n    model: §\n",
      WORKFLOW_YAML,
      data
    );
    assert.deepStrictEqual(labels(result), ["none"]);
    assert.deepStrictEqual(data.modelRequests, []);
  });

  test("model works in JSON, escaped inside the string", () => {
    const result = complete(
      '{ "harness": "claude-cli", "prompt": "x", "model": "§" }',
      WORKFLOW_JSON
    );
    assert.deepStrictEqual(labels(result), ["none", "claude-sonnet"]);
    assert.strictEqual(
      result.items.find((item) => item.label === "claude-sonnet")?.insertText,
      "claude-sonnet"
    );
  });

  test("a JSON value outside a string is inserted quoted", () => {
    const result = complete(
      '{ "prompt": "x", "executionMode": § }',
      WORKFLOW_JSON
    );
    assert.strictEqual(
      result.items.find((item) => item.label === "headless")?.insertText,
      '"headless"'
    );
  });

  test("agents are offered for agent", () => {
    assert.deepStrictEqual(
      labels(complete("steps:\n  - prompt: hi\n    agent: §\n")),
      ["reviewer"]
    );
  });

  test("skills are offered per list item, minus those already listed", () => {
    const result = complete(
      "steps:\n  - prompt: hi\n    skills:\n      - alpha\n      - §\n"
    );
    assert.deepStrictEqual(labels(result), ["beta"]);
    const flow = complete("steps:\n  - prompt: hi\n    skills: [alpha, §]\n");
    assert.deepStrictEqual(labels(flow), ["beta"]);
  });

  test("mcpServers always includes the built-in ctrlyoke server", () => {
    const result = complete(
      "steps:\n  - prompt: hi\n    mcpServers:\n      - §\n"
    );
    assert.deepStrictEqual(labels(result), ["ctrlyoke", "github"]);
  });

  test("secrets come from the registry", () => {
    const result = complete(
      "steps:\n  - prompt: hi\n    secrets:\n      - §\n"
    );
    assert.deepStrictEqual(labels(result), ["API_TOKEN"]);
  });

  test("priorContext offers keywords and earlier steps, numbered from the document", () => {
    const result = complete(
      "steps:\n  - name: Plan\n    prompt: a\n  - prompt: b\n  - prompt: c\n    priorContext: §\n"
    );
    const keywords = [
      "all",
      "previous",
      "none",
      "finalStepAll",
      "finalStepPrevious",
    ];
    for (const keyword of keywords)
      assert.ok(labels(result).includes(keyword), keyword);
    const first = result.items.find((item) => item.label === "[1]");
    assert.strictEqual(first?.insertText, "[1]");
    assert.strictEqual(first?.detail, "Plan");
    assert.ok(labels(result).includes("[2]"));
    assert.ok(!labels(result).includes("[3]"), "a step cannot point at itself");
  });

  test("a priorContext array item offers step numbers", () => {
    const result = complete(
      "steps:\n  - prompt: a\n  - prompt: b\n    priorContext: [1, §]\n"
    );
    assert.deepStrictEqual(labels(result), []);
    const block = complete(
      "steps:\n  - prompt: a\n  - prompt: b\n  - prompt: c\n    priorContext:\n      - §\n"
    );
    assert.deepStrictEqual(labels(block), ["1", "2"]);
  });

  test("step numbers count parallel members after flattening", () => {
    const result = complete(
      "steps:\n  - prompt: a\n  - parallel:\n      - prompt: b\n      - prompt: c\n  - prompt: d\n    priorContext:\n      - §\n"
    );
    assert.deepStrictEqual(labels(result), ["1", "2", "3"]);
  });

  test("a parallel member cannot point at its own group", () => {
    const result = complete(
      "steps:\n  - prompt: a\n  - parallel:\n      - prompt: b\n      - prompt: c\n        priorContext:\n          - §\n"
    );
    assert.deepStrictEqual(labels(result), ["1"]);
  });

  test("sessionId offers finalStep when one exists, plus earlier step numbers", () => {
    const result = complete(
      "steps:\n  - prompt: a\n  - prompt: b\n    sessionId: §\nfinalStep:\n  prompt: z\n"
    );
    assert.deepStrictEqual(labels(result), ["finalStep", "1"]);
    const none = complete(
      "steps:\n  - prompt: a\n  - prompt: b\n    sessionId: §\n"
    );
    assert.deepStrictEqual(labels(none), ["1"]);
  });

  test("sessionId skips script steps, which have no session", () => {
    const result = complete(
      "steps:\n  - type: script\n    script: x\n  - prompt: a\n  - prompt: b\n    sessionId: §\n"
    );
    assert.deepStrictEqual(labels(result), ["2"]);
  });

  test("the final step can reference every queue step", () => {
    const result = complete(
      "steps:\n  - prompt: a\n  - prompt: b\nfinalStep:\n  prompt: z\n  sessionId: §\n"
    );
    assert.deepStrictEqual(labels(result), ["finalStep", "1", "2"]);
  });

  test("numbers are not offered inside a quoted scalar", () => {
    const result = complete(
      'steps:\n  - prompt: a\n  - prompt: b\n    sessionId: "§"\n'
    );
    assert.deepStrictEqual(labels(result), []);
    const priorContext = complete(
      'steps:\n  - prompt: a\n  - prompt: b\n    priorContext: "§"\n'
    );
    assert.ok(
      !labels(priorContext).includes("[1]"),
      "a [N] array inside a string would become text"
    );
  });

  test("values with YAML-special text are quoted; quoted scalars are escaped", () => {
    const data = new StubData({
      [HARNESS_IDS.CLAUDE_CLI]: [{ id: "a: b" }, { id: "yes" }, { id: 'q"x' }],
    });
    const plain = complete(
      "harness: claude-cli\nsteps:\n  - prompt: hi\n    model: §\n",
      WORKFLOW_YAML,
      data
    );
    const insert = (label: string) =>
      plain.items.find((item) => item.label === label)?.insertText;
    assert.strictEqual(insert("a: b"), '"a: b"');
    assert.strictEqual(insert("yes"), '"yes"');
    assert.strictEqual(insert("none"), "none");
    const reserved = complete(
      "steps:\n  - prompt: hi\n    mcpServers:\n      - §\n",
      WORKFLOW_YAML,
      new (class extends StubData {
        override getMcpServers(): readonly string[] {
          return ["@scope/srv", ".inf"];
        }
      })()
    );
    const reservedInsert = (label: string) =>
      reserved.items.find((item) => item.label === label)?.insertText;
    assert.strictEqual(reservedInsert("@scope/srv"), '"@scope/srv"');
    assert.strictEqual(reservedInsert(".inf"), '".inf"');
    const double = complete(
      'harness: claude-cli\nsteps:\n  - prompt: hi\n    model: "§"\n',
      WORKFLOW_YAML,
      data
    );
    assert.strictEqual(
      double.items.find((item) => item.label === 'q"x')?.insertText,
      'q\\"x'
    );
  });

  test("the replace range covers the partial value", () => {
    const result = complete("steps:\n  - prompt: hi\n    harness: cla§\n");
    assert.strictEqual(
      result.text.slice(result.replaceRange.start, result.replaceRange.end),
      "cla"
    );
    const empty = complete("steps:\n  - prompt: hi\n    harness: §\n");
    assert.strictEqual(empty.replaceRange.start, empty.replaceRange.end);
  });

  test("keys with no value list offer nothing", () => {
    assert.deepStrictEqual(complete("steps:\n  - name: §\n").items, []);
  });
});

/**
 * Applies the item labelled `label` to the replace range, then types `suffix`
 * after it (a JSON key needs a value before the document parses).
 */
function apply(
  result: WorkflowFileCompletions & { text: string },
  label: string,
  suffix = ""
): string {
  const item = result.items.find((candidate) => candidate.label === label);
  assert.ok(item, `no "${label}" item in ${JSON.stringify(labels(result))}`);
  const { start, end } = result.replaceRange;
  return (
    result.text.slice(0, start) +
    (item.insertText ?? item.label) +
    suffix +
    result.text.slice(end)
  );
}

function parseJsonStrict(text: string): unknown {
  const errors: ParseError[] = [];
  const value = parseJsonc(text, errors, {
    allowTrailingComma: false,
    disallowComments: false,
  }) as unknown;
  assert.deepStrictEqual(errors, [], `invalid JSON:\n${text}`);
  return value;
}

function parseYamlStrict(text: string): unknown {
  const doc = parseDocument(text);
  assert.deepStrictEqual(
    doc.errors.map((error) => error.code),
    [],
    `invalid YAML:\n${text}`
  );
  return doc.toJS() as unknown;
}

suite("WorkflowFileCompletionCore: inserts leave a valid document", () => {
  test("a JSON array with no typed quote offers element items", () => {
    const empty = complete(
      '{"steps": [{"prompt": "a", "skills": [§]}]}',
      WORKFLOW_JSON
    );
    assert.deepStrictEqual(labels(empty), ["alpha", "beta"]);
    assert.deepStrictEqual(parseJsonStrict(apply(empty, "alpha")), {
      steps: [{ prompt: "a", skills: ["alpha"] }],
    });

    const second = complete(
      '{"steps": [{"prompt": "a", "skills": ["alpha", §]}]}',
      WORKFLOW_JSON
    );
    assert.deepStrictEqual(labels(second), ["beta"]);
    assert.deepStrictEqual(parseJsonStrict(apply(second, "beta")), {
      steps: [{ prompt: "a", skills: ["alpha", "beta"] }],
    });
  });

  test("a JSON priorContext array offers bare step numbers, not [n] or keywords", () => {
    const result = complete(
      '{"steps": [{"prompt": "a"}, {"prompt": "b", "priorContext": [§]}]}',
      WORKFLOW_JSON
    );
    assert.deepStrictEqual(labels(result), ["1"]);
    assert.deepStrictEqual(parseJsonStrict(apply(result, "1")), {
      steps: [{ prompt: "a" }, { prompt: "b", priorContext: [1] }],
    });
  });

  test("a JSON list item typed after a value without a comma gets one", () => {
    for (const marked of [
      '{"steps": [{"prompt": "a", "skills": ["alpha" §]}]}',
      '{"steps": [{"prompt": "a", "skills": ["alpha"§]}]}',
    ]) {
      const result = complete(marked, WORKFLOW_JSON);
      assert.deepStrictEqual(
        parseJsonStrict(apply(result, "beta")),
        { steps: [{ prompt: "a", skills: ["alpha", "beta"] }] },
        marked
      );
    }
  });

  test("a YAML flow sequence item stays valid", () => {
    const result = complete(
      "steps:\n  - prompt: a\n  - prompt: b\n    priorContext: [§]\n"
    );
    assert.deepStrictEqual(labels(result), ["1"]);
    assert.deepStrictEqual(parseYamlStrict(apply(result, "1")), {
      steps: [{ prompt: "a" }, { prompt: "b", priorContext: [1] }],
    });
    const skills = complete("steps:\n  - prompt: hi\n    skills: [§]\n");
    assert.deepStrictEqual(parseYamlStrict(apply(skills, "alpha")), {
      steps: [{ prompt: "hi", skills: ["alpha"] }],
    });
  });

  test("keys inside a YAML flow mapping insert single-line flow syntax", () => {
    const result = complete("steps:\n  - { prompt: hi, §}\n");
    for (const key of ["endCondition", "hooks", "preCondition", "harness"]) {
      const item = result.items.find((candidate) => candidate.label === key);
      assert.strictEqual(item?.insertText, `${key}: `, key);
      const parsed = parseYamlStrict(apply(result, key)) as {
        steps: Record<string, unknown>[];
      };
      assert.ok(key in parsed.steps[0], key);
    }
    // An undecided flow step offers `prompt` without the `|` block header.
    const undecided = complete("steps:\n  - { name: x, §}\n");
    assert.strictEqual(
      undecided.items.find((item) => item.label === "prompt")?.insertText,
      "prompt: "
    );
    assert.deepStrictEqual(parseYamlStrict(apply(undecided, "prompt", "hi")), {
      steps: [{ name: "x", prompt: "hi" }],
    });
    // A half-typed key in the flow mapping is still a flow key.
    const partial = complete("steps:\n  - { prompt: hi, end§ }\n");
    assert.strictEqual(
      partial.items.find((item) => item.label === "endCondition")?.insertText,
      "endCondition: "
    );
    parseYamlStrict(apply(partial, "endCondition"));
  });

  test("block mappings keep their multi-line snippets", () => {
    const result = complete("steps:\n  - prompt: hi\n    §\n");
    assert.ok(
      result.items
        .find((item) => item.label === "endCondition")
        ?.insertText?.includes("\n")
    );
  });

  test("a JSON key after a completed value is preceded by a comma", () => {
    const result = complete('{"prompt":"a"\n  §\n}', WORKFLOW_JSON);
    assert.strictEqual(
      result.items.find((item) => item.label === "harness")?.insertText,
      ', "harness": '
    );
    assert.deepStrictEqual(
      parseJsonStrict(apply(result, "harness", '"claude-cli"')),
      { prompt: "a", harness: "claude-cli" }
    );
    // Across a comment, and replacing a key whose quotes are already typed.
    const quoted = complete('{"prompt":"a" // note\n  "ha§"\n}', WORKFLOW_JSON);
    assert.deepStrictEqual(
      parseJsonStrict(apply(quoted, "harness", '"claude-cli"')),
      { prompt: "a", harness: "claude-cli" }
    );
    for (const marked of [
      '{"steps": [{"prompt": "a"}], "worktree": {"enabled": true}\n  §\n}',
      '{"steps": [{"prompt": "a", "skills": ["x"]\n  §\n}]}',
      '{"steps": [{"prompt": "a", "timeout": 5\n  §\n}]}',
      '{"steps": [{"prompt": "a", "resumeSession": false\n  §\n}]}',
    ]) {
      const after = complete(marked, WORKFLOW_JSON);
      const key = after.items[0]?.label;
      assert.ok(key, marked);
      parseJsonStrict(apply(after, key, "null"));
    }
  });

  test("a JSON key after an existing comma or brace gets no extra comma", () => {
    for (const marked of [
      '{"prompt":"a",\n  §\n}',
      '{"prompt":"a", /* c */ §}',
      "{§}",
      '{"steps": [{§}]}',
    ]) {
      const result = complete(marked, WORKFLOW_JSON);
      const harness = result.items.find((item) => item.label === "harness");
      assert.strictEqual(harness?.insertText, '"harness": ', marked);
      parseJsonStrict(apply(result, "harness", "null"));
    }
  });
});

suite("escapeJsonStringFragment", () => {
  test("escapes quotes, backslashes and line breaks", () => {
    assert.strictEqual(escapeJsonStringFragment('a"b\\c\nd'), 'a\\"b\\\\c\\nd');
  });
});

suite("WorkflowFileCompletionCore: sub-workflow steps", () => {
  test("an undecided step offers workflow, and type offers every kind", () => {
    assert.ok(labels(complete("steps:\n  - §\n")).includes("workflow"));
    assert.ok(labels(complete("finalStep:\n  §\n")).includes("workflow"));
    assert.deepStrictEqual(labels(complete("steps:\n  - type: §\n")), [
      "prompt",
      "script",
      "workflow",
    ]);
  });

  test("a workflow step offers only its own keys", () => {
    const keys = labels(complete("steps:\n  - type: workflow\n    §\n"));
    for (const key of ["workflow", "onFail", "name", "enabled", "color"]) {
      assert.ok(keys.includes(key), key);
    }
    for (const key of [
      "prompt",
      "script",
      "harness",
      "compareSource",
      "endCondition",
      "worktree",
      "parallel",
    ]) {
      assert.ok(!keys.includes(key), key);
    }
    const member = labels(
      complete(
        "steps:\n  - parallel:\n      - type: workflow\n        workflow: a.ctrlyoke.yaml\n        §\n"
      )
    );
    assert.ok(member.includes("onFail") && !member.includes("harness"));
  });

  test("a typeless step with a workflow key offers workflow-step keys", () => {
    const keys = labels(
      complete("steps:\n  - workflow: a.ctrlyoke.yaml\n    §\n")
    );
    for (const key of ["onFail", "name", "enabled"]) {
      assert.ok(keys.includes(key), key);
    }
    for (const key of ["prompt", "script", "harness", "compareSource"]) {
      assert.ok(!keys.includes(key), key);
    }
  });

  test("prompt and script steps never offer workflow", () => {
    assert.ok(
      !labels(complete("steps:\n  - prompt: hi\n    §\n")).includes("workflow")
    );
    const script = labels(complete("steps:\n  - type: script\n    §\n"));
    assert.ok(!script.includes("workflow"));
    assert.ok(script.includes("onFail"), "onFail is a script key too");
  });

  test("roots offer workflow only as a single-step workflow root", () => {
    assert.ok(
      !labels(complete("steps:\n  - prompt: hi\n§\n")).includes("workflow")
    );
    assert.ok(!labels(complete("prompt: hi\n§\n")).includes("workflow"));
    assert.ok(!labels(complete("type: script\n§\n")).includes("workflow"));
    assert.ok(labels(complete("§\n")).includes("workflow"));

    const keys = labels(complete("type: workflow\n§\n"));
    for (const key of ["workflow", "onFail", "worktree", "vars", "maxSteps"]) {
      assert.ok(keys.includes(key), key);
    }
    for (const key of [
      "steps",
      "finalStep",
      "conditions",
      "worktreePresets",
      "prompt",
      "script",
      "harness",
      "compareSource",
    ]) {
      assert.ok(!keys.includes(key), key);
    }
  });

  test("single-step script and workflow roots do not offer conditions or worktreePresets", () => {
    for (const marked of ["type: script\n§\n", "type: workflow\n§\n"]) {
      const keys = labels(complete(marked));
      assert.ok(!keys.includes("conditions"), marked);
      assert.ok(!keys.includes("worktreePresets"), marked);
    }
    assert.ok(labels(complete("prompt: hi\n§\n")).includes("conditions"));
  });

  const INLINE_EXCLUDED_KEYS = [
    "$schema",
    "schemaVersion",
    "_templateMeta",
    "trustedExternalRoots",
    "_runtime",
    "parallelGroups",
    "startedAt",
    "definitionRevision",
  ];
  const STEP_ONLY_EXCLUDED_KEYS = [
    "steps",
    "finalStep",
    "vars",
    "worktree",
    "maxSteps",
    "conditions",
    "worktreePresets",
  ];

  test("an inline definition offers a whole workflow's keys and none of the file's", () => {
    for (const marked of [
      "steps:\n  - type: workflow\n    workflow:\n      §\n",
      "finalStep:\n  type: workflow\n  workflow:\n    §\n",
    ]) {
      const keys = labels(complete(marked));
      for (const key of [
        "steps",
        "finalStep",
        "vars",
        "worktree",
        "maxSteps",
        "conditions",
        "worktreePresets",
        "prompt",
        "script",
        "harness",
        "workflow",
      ]) {
        assert.ok(keys.includes(key), `${marked}: ${key}`);
      }
      for (const key of INLINE_EXCLUDED_KEYS) {
        assert.ok(!keys.includes(key), `${marked}: ${key}`);
      }
    }
    // The file root still offers its own keys.
    const root = labels(complete("§\n"));
    for (const key of ["$schema", "schemaVersion", "trustedExternalRoots"]) {
      assert.ok(root.includes(key), key);
    }
    const json = labels(
      complete(
        '{ "steps": [ { "type": "workflow", "workflow": { § } } ] }',
        WORKFLOW_JSON
      )
    );
    assert.ok(json.includes("steps") && json.includes("vars"));
    for (const key of INLINE_EXCLUDED_KEYS) {
      assert.ok(!json.includes(key), key);
    }
  });

  test("an inline shorthand definition offers only its own shape's keys", () => {
    const prompt = labels(
      complete(
        "finalStep:\n  type: workflow\n  workflow:\n    prompt: hi\n    §\n"
      )
    );
    for (const key of ["worktree", "vars", "maxSteps", "conditions"]) {
      assert.ok(prompt.includes(key), key);
    }
    for (const key of [
      "script",
      "steps",
      "finalStep",
      ...INLINE_EXCLUDED_KEYS,
    ]) {
      assert.ok(!prompt.includes(key), key);
    }
    const script = labels(
      complete(
        "steps:\n  - type: workflow\n    workflow:\n      type: script\n      §\n"
      )
    );
    assert.ok(script.includes("script") && script.includes("worktree"));
    for (const key of ["steps", "conditions", "worktreePresets", "prompt"]) {
      assert.ok(!script.includes(key), key);
    }
    const queue = labels(
      complete(
        "steps:\n  - type: workflow\n    workflow:\n      steps: []\n      §\n"
      )
    );
    assert.ok(queue.includes("finalStep") && queue.includes("worktreePresets"));
    for (const key of ["prompt", "script", "type", "onFail"]) {
      assert.ok(!queue.includes(key), key);
    }
    assert.deepStrictEqual(
      labels(
        complete("steps:\n  - type: workflow\n    workflow:\n      type: §\n")
      ),
      ["prompt", "script", "workflow"]
    );
    assert.deepStrictEqual(
      labels(
        complete(
          "steps:\n  - type: workflow\n    workflow:\n      prompt: hi\n      worktree: §\n"
        )
      ).sort(),
      ["false", "true"]
    );
  });

  /** An inline definition nested `depth` levels deep inside queue steps. */
  function nestedInline(depth: number, tail: string): string {
    const lines: string[] = [];
    for (let level = 0; level < depth; level++) {
      const indent = "      ".repeat(level);
      lines.push(
        `${indent}steps:`,
        `${indent}  - type: workflow`,
        `${indent}    workflow:`
      );
    }
    return `${lines.join("\n")}\n${tail}`;
  }

  test("every slot of an inline definition offers that slot's keys, at any depth", () => {
    for (const depth of [1, 2, 3]) {
      const indent = "      ".repeat(depth);
      const slot = (body: string) =>
        labels(complete(nestedInline(depth, body)));

      const definition = slot(`${indent}§\n`);
      for (const key of ["steps", "finalStep", "vars", "worktree"]) {
        assert.ok(
          definition.includes(key),
          `depth ${depth} definition: ${key}`
        );
      }
      for (const key of INLINE_EXCLUDED_KEYS) {
        assert.ok(!definition.includes(key), `depth ${depth}: ${key}`);
      }

      const queueStep = slot(
        `${indent}steps:\n${indent}  - prompt: a\n${indent}    §\n`
      );
      assert.ok(queueStep.includes("harness"), `depth ${depth} queue step`);
      for (const key of [...STEP_ONLY_EXCLUDED_KEYS, ...INLINE_EXCLUDED_KEYS]) {
        assert.ok(
          !queueStep.includes(key),
          `depth ${depth} queue step: ${key}`
        );
      }
      assert.ok(!queueStep.includes("script"));

      const undecided = slot(`${indent}steps:\n${indent}  - §\n`);
      for (const key of ["prompt", "script", "type", "parallel", "workflow"]) {
        assert.ok(undecided.includes(key), `depth ${depth} undecided: ${key}`);
      }
      assert.ok(!undecided.includes("steps"));

      const member = slot(
        `${indent}steps:\n${indent}  - parallel:\n${indent}      - type: script\n${indent}        §\n`
      );
      assert.ok(member.includes("script") && member.includes("shell"));
      for (const key of [...STEP_ONLY_EXCLUDED_KEYS, "prompt", "parallel"]) {
        assert.ok(!member.includes(key), `depth ${depth} member: ${key}`);
      }

      const finalStep = slot(
        `${indent}finalStep:\n${indent}  prompt: done\n${indent}  §\n`
      );
      assert.ok(finalStep.includes("endCondition"));
      for (const key of [...STEP_ONLY_EXCLUDED_KEYS, "script"]) {
        assert.ok(!finalStep.includes(key), `depth ${depth} finalStep: ${key}`);
      }

      const workflowStep = slot(
        `${indent}steps:\n${indent}  - type: workflow\n${indent}    §\n`
      );
      assert.ok(
        workflowStep.includes("workflow") && workflowStep.includes("onFail")
      );
      assert.ok(!workflowStep.includes("harness"));
    }
  });

  test("an inline queue step's nested objects use the schema outline", () => {
    const endCondition = labels(
      complete(
        nestedInline(
          2,
          "            steps:\n              - prompt: a\n                endCondition:\n                  §\n"
        )
      )
    );
    assert.ok(
      endCondition.includes("script") && endCondition.includes("maxRetries")
    );
    const worktree = labels(
      complete(nestedInline(2, "            worktree:\n              §\n"))
    );
    assert.ok(worktree.includes("mode") || worktree.includes("branch"));
  });

  test("a multi-step inline definition offers its own local step numbers and sessions", () => {
    // The parent queue has two steps; the child's numbers restart at 1 and
    // count parallel members individually.
    const prefix = [
      "steps:",
      "  - prompt: parent a",
      "  - prompt: parent b",
      "  - type: workflow",
      "    workflow:",
      "      steps:",
      "        - prompt: child a",
      "        - parallel:",
      "            - prompt: member b",
      "            - type: script",
      "              script: x",
      "            - prompt: member d",
      "        - prompt: child e",
      "          sessionId: §",
      "      finalStep:",
      "        prompt: wrap",
      "",
    ].join("\n");
    assert.deepStrictEqual(labels(complete(prefix)), [
      "finalStep",
      "1",
      "2",
      "4",
    ]);
    const priorContext = complete(
      prefix.replace("sessionId: §", "priorContext:\n            - §")
    );
    assert.deepStrictEqual(labels(priorContext), ["1", "2", "3", "4"]);
    // A parallel member cannot point at its own group.
    const member = complete(
      prefix
        .replace("sessionId: §\n", "\n")
        .replace(
          "- prompt: member d",
          "- prompt: member d\n              sessionId: §"
        )
    );
    assert.deepStrictEqual(labels(member), ["finalStep", "1"]);
    // The inline final step sees every inline queue step, not the parent's.
    const final = complete(
      "steps:\n  - prompt: p\n  - type: workflow\n    workflow:\n      steps:\n        - prompt: a\n        - prompt: b\n      finalStep:\n        prompt: z\n        sessionId: §\n"
    );
    assert.deepStrictEqual(labels(final), ["finalStep", "1", "2"]);
    // A nested definition numbers against its own queue again.
    const nested = complete(
      "steps:\n  - type: workflow\n    workflow:\n      steps:\n        - prompt: outer a\n        - prompt: outer b\n        - type: workflow\n          workflow:\n            steps:\n              - prompt: inner a\n              - prompt: inner b\n                sessionId: §\n"
    );
    assert.deepStrictEqual(labels(nested), ["1"]);
  });

  test("an inline definition with a queue also offers the relative selectors", () => {
    const text =
      "steps:\n  - type: workflow\n    workflow:\n      steps:\n        - prompt: a\n        - prompt: b\n          priorContext: §\n";
    assert.ok(labels(complete(text)).includes("previous"));
  });

  test("an inline definition offers no parent step numbers, sessions or relative selectors", () => {
    const prefix =
      "steps:\n  - prompt: a\n  - prompt: b\n  - type: workflow\n    workflow:\n      prompt: c\n";
    assert.deepStrictEqual(
      labels(complete(`${prefix}      sessionId: §\n`)),
      []
    );
    assert.deepStrictEqual(
      labels(complete(`${prefix}      priorContext: §\n`)),
      ["none"]
    );
    assert.deepStrictEqual(
      labels(complete(`${prefix}      priorContext:\n        - §\n`)),
      []
    );
  });

  test("an inline definition's model follows its own harness, then the parent's", () => {
    const own = complete(
      "steps:\n  - type: workflow\n    workflow:\n      harness: claude-cli\n      prompt: x\n      model: §\n"
    );
    assert.deepStrictEqual(labels(own), ["none", "claude-sonnet"]);
    const inherited = complete(
      "harness: claude-cli\nsteps:\n  - type: workflow\n    workflow:\n      prompt: x\n      model: §\n"
    );
    assert.deepStrictEqual(labels(inherited), ["none", "claude-sonnet"]);
  });

  test("a nested inline step's model follows the nearest enclosing harness", () => {
    const prefix = (inner: string) =>
      `harness: codex-cli\nsteps:\n  - type: workflow\n    workflow:\n      harness: claude-cli\n      steps:\n        - type: workflow\n          workflow:\n${inner}`;
    assert.deepStrictEqual(
      labels(
        complete(
          prefix(
            "            steps:\n              - prompt: x\n                model: §\n"
          )
        )
      ),
      ["none", "claude-sonnet"]
    );
    assert.deepStrictEqual(
      labels(
        complete(
          prefix(
            "            harness: codex-cli\n            steps:\n              - prompt: x\n                model: §\n"
          )
        )
      ),
      ["none", "gpt-codex"]
    );
  });

  test("sessionId skips workflow steps; priorContext still offers them", () => {
    const prefix =
      "steps:\n  - prompt: a\n  - type: workflow\n    workflow: b.ctrlyoke.yaml\n  - prompt: c\n";
    assert.deepStrictEqual(labels(complete(`${prefix}    sessionId: §\n`)), [
      "1",
    ]);
    assert.deepStrictEqual(
      labels(complete(`${prefix}    priorContext:\n      - §\n`)),
      ["1", "2"]
    );
  });

  test("picking workflow on an untyped step also writes type: workflow", () => {
    const yaml = complete("steps:\n  - wor§\n");
    const inserted = apply(yaml, "workflow", "flows/a.ctrlyoke.yaml");
    assert.deepStrictEqual(parseYamlStrict(inserted), {
      steps: [{ type: "workflow", workflow: "flows/a.ctrlyoke.yaml" }],
    });
    const root = complete("§\n");
    assert.strictEqual(
      root.items.find((item) => item.label === "workflow")?.insertText,
      "type: workflow\nworkflow: "
    );
    const typed = complete("steps:\n  - type: workflow\n    §\n");
    assert.strictEqual(
      typed.items.find((item) => item.label === "workflow")?.insertText,
      "workflow: "
    );
    const flow = complete("steps:\n  - { name: x, § }\n");
    assert.deepStrictEqual(
      parseYamlStrict(apply(flow, "workflow", "a.ctrlyoke.yaml")),
      { steps: [{ name: "x", type: "workflow", workflow: "a.ctrlyoke.yaml" }] }
    );
    const json = complete('{ "steps": [ { § } ] }', WORKFLOW_JSON);
    assert.deepStrictEqual(
      parseJsonStrict(apply(json, "workflow", '"a.ctrlyoke.yaml"')),
      { steps: [{ type: "workflow", workflow: "a.ctrlyoke.yaml" }] }
    );
  });

  test("the type snippet names every step type", () => {
    assert.strictEqual(
      getWorkflowPropertySnippet(WORKFLOW_OBJECT_KINDS.PROMPT_STEP, "type")
        .detail,
      'Step type: "prompt" | "script" | "workflow"'
    );
  });

  test("a workflow path gets no core items, only the range host items replace", () => {
    const result = complete(
      "steps:\n  - type: workflow\n    workflow: ./flows/ch§\n"
    );
    assert.deepStrictEqual(result.items, []);
    assert.strictEqual(
      result.text.slice(result.replaceRange.start, result.replaceRange.end),
      "./flows/ch"
    );
  });

  test("workflow path inserts stay plain when they can, escaped where they must", () => {
    const at = (marked: string, kind: WorkflowFileKind = WORKFLOW_YAML) => {
      const offset = marked.indexOf("§");
      const text = marked.slice(0, offset) + marked.slice(offset + 1);
      return getWorkflowLocation(text, offset, kind);
    };
    const plain = at("type: workflow\nworkflow: §\n");
    assert.strictEqual(
      formatWorkflowFilePathInsert("./flows/a.ctrlyoke.yaml", plain),
      "./flows/a.ctrlyoke.yaml"
    );
    assert.strictEqual(
      formatWorkflowFilePathInsert("@team/a.ctrlyoke.yaml", plain),
      '"@team/a.ctrlyoke.yaml"'
    );
    assert.strictEqual(
      formatWorkflowFilePathInsert(
        "a 'b'.ctrlyoke.yaml",
        at("type: workflow\nworkflow: '§'\n")
      ),
      "a ''b''.ctrlyoke.yaml"
    );
    assert.strictEqual(
      formatWorkflowFilePathInsert(
        "./a.ctrlyoke.yaml",
        at('{ "type": "workflow", "workflow": § }', WORKFLOW_JSON)
      ),
      '"./a.ctrlyoke.yaml"'
    );
    assert.strictEqual(
      formatWorkflowFilePathInsert(
        './a".ctrlyoke.yaml',
        at('{ "type": "workflow", "workflow": "§" }', WORKFLOW_JSON)
      ),
      './a\\".ctrlyoke.yaml'
    );
  });
});
