import * as assert from "assert";
import { suite, test } from "mocha";
import {
  buildPriorContextXmlFromItems,
  type PriorContextItem,
} from "../../core/HarnessIntegration";
import type { ScriptVerdict } from "../../types/CtrlYokeTypes";
import {
  COMPARE_SOURCES,
  CONDITION_ACTIONS,
  PRIOR_CONTEXT_ITEM_TYPES,
  PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS,
  PRIOR_CONTEXT_LIMITS,
  PRIOR_CONTEXT_SCOPES,
  SCRIPT_OPERATORS,
  SCRIPT_VERDICT_OUTCOMES,
  STEP_TYPES,
  USER_STEER_ATTRIBUTIONS,
} from "../../types/DashboardConstants";
import {
  inlinePriorContextRefToPriorContext,
  mergePriorContextReferences,
} from "../../utils/PriorContextMerge";

suite("prior-context XML", () => {
  test("formats queue, script, and final-loop values supplied by the resolver", () => {
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: STEP_TYPES.PROMPT,
        name: "plan",
        prompt: "plan it",
        text: "answer",
        detail: "full",
      },
      {
        index: 1,
        stepKind: "script",
        name: "test",
        text: "pass\n0",
        detail: "full",
        scriptOutput: {
          command: "npm test",
          stdout: "pass",
          stderr: "",
          exitCode: 0,
        },
      },
      {
        index: 2,
        stepKind: "prompt" as const,
        text: "final answer",
        detail: "full",
        type: PRIOR_CONTEXT_ITEM_TYPES.FINAL_STEP,
      },
    ]);

    assert.ok(xml.includes("<priorContext>"));
    assert.ok(xml.includes("<prompt>\nplan it\n</prompt>"));
    assert.ok(xml.includes("<command>\nnpm test\n</command>"));
    assert.ok(
      xml.includes(
        `<step index="3" type="${PRIOR_CONTEXT_ITEM_TYPES.FINAL_STEP}">`
      )
    );
  });

  test("renders workflow metadata and recursively nested child output", () => {
    const xml = buildPriorContextXmlFromItems([
      {
        index: 1,
        name: "lane & merge",
        stepKind: STEP_TYPES.WORKFLOW,
        detail: "full",
        workflowPath: "waves/a&b.yaml",
        subWorkflow: {
          output: {
            resolvedWorkflowPath: "/private/absolute/child.yaml",
            child: { segment: "child-seg", attempt: 1 },
            outcome: { status: "completed" as never },
            worktree: {
              mode: "managed" as never,
              branchName: "feature&one",
              baseCommit: "abc",
              finalBranchTip: "def",
              changedFileCount: 2,
              mergeOutcome: "conflict" as never,
              conflictFiles: ["src/a.ts"],
            },
          },
          childRun: {
            workflowKey: "root&key" as never,
            runRef: 'run"1' as never,
            child: [{ segment: "child-seg", attempt: 1 }],
          },
          children: [
            {
              index: 0,
              name: "child step",
              prompt: "implement",
              text: "done",
              detail: "full",
              stepKind: STEP_TYPES.WORKFLOW,
              subWorkflow: {
                output: {
                  child: { segment: "grandchild-seg", attempt: 2 },
                  outcome: { status: "completed" as never },
                },
                childRun: {
                  workflowKey: "root&key" as never,
                  runRef: 'run"1' as never,
                  child: [
                    { segment: "child-seg", attempt: 1 },
                    { segment: "grandchild-seg", attempt: 2 },
                  ],
                },
              },
            },
          ],
        },
      },
    ]);

    assert.ok(
      xml.includes('name="lane &amp; merge" workflow="waves/a&amp;b.yaml"'),
      xml
    );
    assert.ok(!xml.includes("/private/absolute"), xml);
    assert.ok(
      xml.includes(
        'workflowKey="root&amp;key" runRef="run&quot;1" child="child-seg#1" outcome="completed"'
      ),
      xml
    );
    assert.ok(xml.includes('<merge result="conflict">src/a.ts</merge>'), xml);
    assert.ok(xml.includes('child="child-seg#1/grandchild-seg#2"'), xml);
  });

  test("omits unset worktree attributes", () => {
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: STEP_TYPES.WORKFLOW,
        detail: "full",
        subWorkflow: {
          output: {
            child: { segment: "child-seg", attempt: 1 },
            outcome: { status: "completed" as never },
            worktree: { mode: "managed" } as never,
          },
          children: [],
        },
      },
    ]);
    assert.ok(xml.includes('<worktree mode="managed"/>\n'), xml);
    assert.ok(!xml.includes("filesChanged="), xml);
    assert.ok(!xml.includes('branch=""'), xml);
    assert.ok(!xml.includes('base=""'), xml);
    assert.ok(!xml.includes('tip=""'), xml);
  });

  test("marks an unavailable workflow child run", () => {
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        detail: "full",
        stepKind: STEP_TYPES.WORKFLOW,
        subWorkflow: {
          output: {
            child: { segment: "child-seg", attempt: 1 },
            outcome: { status: "completed" as never },
          },
        },
      },
    ]);
    assert.ok(xml.includes("<childRunUnavailable/>"), xml);
  });

  test("renders a childless workflow step's failure with no children and no unavailable marker", () => {
    for (const detail of ["full", "summary"] as const) {
      const xml = buildPriorContextXmlFromItems([
        {
          index: 0,
          detail,
          stepKind: STEP_TYPES.WORKFLOW,
          workflowPath: "waves/a.yaml",
          subWorkflow: {
            output: {
              outcome: {
                status: "failed" as never,
                failedToStart: true,
                failureMessage: 'cycle <a> & "b"',
              },
            },
          },
        },
      ]);
      assert.ok(xml.includes('outcome="failed"'), xml);
      assert.ok(
        xml.includes("<failure>cycle &lt;a&gt; &amp; &quot;b&quot;</failure>"),
        xml
      );
      assert.ok(!xml.includes("workflowKey="), xml);
      assert.ok(!xml.includes("runRef="), xml);
      assert.ok(!xml.includes("<childRunUnavailable/>"), xml);
    }
  });

  test("names the read_output call on field-level markers inside a child step only", () => {
    const run = { workflowKey: "child-key", runRef: "run-child" };
    const call = (index: number, tail?: number) =>
      `readOutput="read_output { run: { workflowKey: child-key, runRef: run-child }, indices: [${index}]${tail === undefined ? "" : `, tail: ${tail}`} }"`;
    const longPrompt = "p".repeat(PRIOR_CONTEXT_LIMITS.PROMPT_HEAD_BYTES + 120);
    const longText = "r".repeat(PRIOR_CONTEXT_LIMITS.OUTPUT_TAIL_BYTES + 77);
    const summaryItem = (index: number): PriorContextItem => ({
      index,
      stepKind: STEP_TYPES.PROMPT,
      detail: "summary",
      prompt: longPrompt,
      text: longText,
    });
    const commandItem: PriorContextItem = {
      index: 5,
      stepKind: STEP_TYPES.PROMPT,
      detail: "full",
      containingRun: run,
      prompt: "p",
      transcript: [
        {
          kind: "command",
          command: "npm test",
          output: { text: "o", omitted: "end", omittedBytes: 9 },
        },
      ],
    };
    const xml = buildPriorContextXmlFromItems([
      summaryItem(0),
      {
        index: 1,
        stepKind: STEP_TYPES.WORKFLOW,
        detail: "summary",
        subWorkflow: {
          output: {
            child: { segment: "child-seg", attempt: 1 },
            outcome: { status: "completed" as never },
          },
          children: [{ ...summaryItem(4), containingRun: run }, commandItem],
        },
      },
    ]);
    // Cut from its end: the hint asks for exactly the omitted tail.
    assert.ok(
      xml.includes(`<prompt omitted="end" omittedBytes="120" ${call(4, 120)}>`),
      xml
    );
    // Cut from its start: the rest is the whole step, so no tail.
    assert.ok(
      xml.includes(`<response omitted="start" omittedBytes="77" ${call(4)}>`),
      xml
    );
    assert.ok(
      xml.includes(`<output omitted="end" omittedBytes="9" ${call(5, 9)}>`),
      xml
    );
    // The parent run's own markers stay bare.
    assert.ok(xml.includes('<prompt omitted="end" omittedBytes="120">'), xml);
    assert.ok(
      xml.includes('<response omitted="start" omittedBytes="77">'),
      xml
    );
  });

  test("budgets child summaries with parent summaries while keeping workflow metadata", () => {
    const childText = "c".repeat(PRIOR_CONTEXT_LIMITS.OUTPUT_TAIL_BYTES);
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: STEP_TYPES.PROMPT,
        name: "parent",
        prompt: "parent prompt",
        text: childText,
        detail: "summary",
      },
      {
        index: 1,
        name: "lane",
        stepKind: STEP_TYPES.WORKFLOW,
        detail: "summary",
        subWorkflow: {
          output: {
            child: { segment: "child-seg", attempt: 1 },
            outcome: { status: "completed" as never },
          },
          childRun: {
            workflowKey: "child" as never,
            runRef: "run-child" as never,
            child: [{ segment: "child-seg", attempt: 1 }],
          },
          children: Array.from({ length: 30 }, (_, index) => ({
            index,
            stepKind: STEP_TYPES.PROMPT,
            ...(index === 0
              ? {
                  containingRun: {
                    workflowKey: "child&key",
                    runRef: 'run"child',
                  },
                }
              : {}),
            name: `child ${index}`,
            prompt: `prompt ${index}`,
            text: childText,
            detail: "summary" as const,
          })),
        },
      },
    ]);

    assert.match(xml, /<step index="2" type="workflow" name="lane"/);
    assert.ok(xml.includes('workflowKey="child"'), xml);
    assert.match(
      xml,
      /<step index="1" name="parent" detail="summary" omitted="all"/
    );
    assert.match(
      xml,
      /<step index="1" name="child 0" detail="summary"[^>]*omitted="all"/
    );
    assert.ok(xml.includes("prompt 29"), "the last child summary is retained");
    assert.ok(!xml.includes('name="lane" detail="summary" omitted="all"'));
    const summaryXml = xml.slice(
      xml.indexOf('<step index="2" type="workflow"')
    );
    const omittedChildCount = [...summaryXml.matchAll(/omitted="all"/g)].length;
    assert.ok(
      omittedChildCount > 0,
      `omitted child count: ${omittedChildCount}`
    );
    assert.ok(
      xml.includes(
        'readOutput="read_output { run: { workflowKey: child&amp;key, runRef: run&quot;child }, indices: [0] }"'
      ),
      xml
    );
  });

  const verdict = (overrides: Partial<ScriptVerdict>): ScriptVerdict => ({
    compareSource: COMPARE_SOURCES.EXIT_CODE,
    operator: SCRIPT_OPERATORS.EQ,
    expected: "0",
    actual: "0",
    exitCode: 0,
    outcome: SCRIPT_VERDICT_OUTCOMES.PASSED,
    action: CONDITION_ACTIONS.CONTINUE,
    durationMs: 5,
    ...overrides,
  });
  const scriptOutput = {
    command: "npm test",
    stdout: "3 failing",
    stderr: "",
    exitCode: 1,
  };

  test("renders a script step's verdict after its exit code", () => {
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: STEP_TYPES.SCRIPT,
        text: "3 failing\n1",
        detail: "full",
        scriptOutput,
        scriptVerdict: verdict({
          actual: "1",
          exitCode: 1,
          outcome: SCRIPT_VERDICT_OUTCOMES.FAILED,
          action: CONDITION_ACTIONS.STOP_WORKFLOW,
        }),
      },
    ]);

    assert.ok(
      xml.includes(
        '<exitCode>1</exitCode>\n<verdict outcome="failed" compareSource="exitCode" operator="eq" expected="0" actual="1"/>\n</step>'
      ),
      xml
    );
  });

  test("states the exit-code fallback when no expected value is set", () => {
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: STEP_TYPES.SCRIPT,
        text: "3 failing\n1",
        detail: "full",
        scriptOutput,
        scriptVerdict: verdict({
          compareSource: COMPARE_SOURCES.STDOUT,
          operator: SCRIPT_OPERATORS.CONTAINS,
          expected: undefined,
          actual: "3 failing",
          exitCode: 1,
          outcome: SCRIPT_VERDICT_OUTCOMES.FAILED,
        }),
      },
    ]);

    assert.ok(
      xml.includes(
        '<verdict outcome="failed" compareSource="exitCode" operator="eq" expected="0" actual="1"/>'
      ),
      xml
    );
  });

  test("does not repeat a stream actual and escapes attribute values", () => {
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: STEP_TYPES.SCRIPT,
        text: "3 failing\n1",
        scriptOutput,
        detail: "full",
        scriptVerdict: verdict({
          compareSource: COMPARE_SOURCES.STDOUT,
          operator: SCRIPT_OPERATORS.MATCHES,
          expected: '"<0> & ok"',
          actual: "3 failing",
          outcome: SCRIPT_VERDICT_OUTCOMES.ERRORED,
          timedOut: true,
          error: "timed out\n  after 5s",
        }),
      },
    ]);

    assert.ok(
      xml.includes(
        '<verdict outcome="errored" compareSource="stdout" operator="matches" expected="&quot;&lt;0&gt; &amp; ok&quot;" timedOut="true" reason="timed out after 5s"/>'
      ),
      xml
    );
  });

  test("renders a script finalStep's verdict after its response", () => {
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: "prompt",
        text: "ok",
        detail: "full",
        type: PRIOR_CONTEXT_ITEM_TYPES.FINAL_STEP,
        scriptVerdict: verdict({}),
      },
    ]);

    assert.ok(
      xml.includes(
        '<response>\nok\n</response>\n<verdict outcome="passed" compareSource="exitCode" operator="eq" expected="0" actual="0"/>\n</step>'
      ),
      xml
    );
  });

  test("leaves steps without a verdict unchanged", () => {
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: "prompt",
        prompt: "plan it",
        text: "answer",
        detail: "full",
      },
      {
        index: 1,
        stepKind: STEP_TYPES.SCRIPT,
        text: "3 failing\n1",
        scriptOutput,
        detail: "full",
      },
    ]);

    assert.strictEqual(
      xml,
      '<priorContext>\n<step index="1">\n<prompt>\nplan it\n</prompt>\n<response>\nanswer\n</response>\n</step>\n<step index="2" type="script">\n<command>\nnpm test\n</command>\n<stdout>\n3 failing\n</stdout>\n<exitCode>1</exitCode>\n</step>\n</priorContext>'
    );
  });

  test("renders every full transcript entry and escapes event attributes", () => {
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: "prompt",
        detail: "full",
        transcript: [
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.THINKING,
            text: "consider",
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.EDIT,
            path: 'src/a&".ts',
            added: 2,
            removed: 1,
            diff: {
              text: "--- a/a\n+++ b/a\n@@ -1 +1,2 @@\n-old\n+new\n+line",
              omitted: "end",
              omittedBytes: 22,
            },
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.CREATE,
            path: "src/new.ts",
            added: 1,
            diff: { text: "+new" },
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.DELETE,
            path: "src/old.ts",
            failed: true,
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.COMMAND,
            command: "npm test",
            exitCode: 1,
            output: { text: "failed", omitted: "start", omittedBytes: 90 },
            failed: true,
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.READ,
            path: "src/a.ts",
            lineStart: 3,
            lineEnd: 8,
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.TOOL,
            name: "server/tool",
            arguments: { text: '{"x":1}' },
            result: { text: "done" },
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.SEARCH,
            query: "A & B",
            results: [{ title: "Result", url: "https://example.test" }],
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.QUESTION,
            questions: [{ question: "Continue?", options: [] }],
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.USER_STEER,
            text: "Keep going",
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.USER_STEER,
            text: "Image resized",
            attribution: USER_STEER_ATTRIBUTIONS.SYSTEM,
          },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.TERMINAL_OUTPUT,
            text: "crashed",
            reason: "exit & failed",
          },
        ],
        earlierAttempts: {
          count: 2,
          filesChanged: [
            { path: "src/old.ts", operation: "deleted", added: 0, removed: 0 },
          ],
          attempts: [
            {
              number: 1,
              runIndex: 0,
              attemptIndex: 0,
              startReason: "initial",
              responseTail: { text: "first" },
            },
            {
              number: 2,
              runIndex: 0,
              attemptIndex: 1,
              startReason: "retry",
              responseTail: { text: "second" },
            },
          ],
          latest: {
            number: 3,
            runIndex: 0,
            attemptIndex: 2,
            startReason: "retry",
            responseTail: { text: "" },
          },
        },
      },
    ]);

    for (const fragment of [
      "<thinking>\nconsider\n</thinking>",
      '<edit path="src/a&amp;&quot;.ts" added="2" removed="1" omitted="end" omittedBytes="22">',
      '<create path="src/new.ts" added="1">',
      '<delete path="src/old.ts" failed="true"/>',
      '<command exitCode="1" failed="true">\nnpm test\n<output omitted="start" omittedBytes="90">\nfailed\n</output>',
      '<read path="src/a.ts" lines="3-8"/>',
      '<tool name="server/tool">\n<arguments>\n{"x":1}\n</arguments>\n<output>\ndone\n</output>\n</tool>',
      '<search query="A &amp; B">',
      "<question>",
      "<userSteer>\nKeep going\n</userSteer>",
      "<systemMessage>\nImage resized\n</systemMessage>",
      '<terminalOutput reason="exit &amp; failed">\ncrashed\n</terminalOutput>',
      '<step index="1" attempt="3" attempts="3">',
      '<earlierAttempts count="2">\n<filesChanged>\nRemoved src/old.ts',
    ])
      assert.ok(xml.includes(fragment), `missing ${fragment}: ${xml}`);
  });

  test("labels a retried step's response and lists its earlier attempts in full detail only", () => {
    const retried = (detail: "full" | "summary") =>
      buildPriorContextXmlFromItems([
        {
          index: 2,
          stepKind: "prompt",
          detail,
          prompt: "Implement it",
          text: "Tree is clean; recording an empty commit.",
          earlierAttempts: {
            count: 1,
            filesChanged: [],
            attempts: [
              {
                number: 1,
                runIndex: 0,
                attemptIndex: 0,
                startReason: "initial",
                terminalState: "completed",
                prompt: "Implement it",
                endCondition: {
                  outcome: "failed",
                  action: "retry",
                  output: { text: "No new commit since abc123" },
                },
                responseTail: {
                  text: "I couldn't complete the implementation in this turn.",
                  omitted: "start",
                  omittedBytes: 40,
                },
              },
            ],
            latest: {
              number: 2,
              runIndex: 0,
              attemptIndex: 1,
              startReason: "retry",
              prompt: "No commit was made. Finish the work.",
              responseTail: { text: "" },
            },
          },
        },
      ]);

    const full = retried("full");
    for (const fragment of [
      '<step index="3" attempt="2" attempts="2">',
      "<prompt>\nImplement it\n</prompt>",
      '<attemptPrompt attempt="2">\nNo commit was made. Finish the work.\n</attemptPrompt>',
      '<earlierAttempts count="1">\n<attempt number="1" startReason="initial" state="completed" endCondition="failed" readOutput="read_output { indices: [2], attempt: 1 }">',
      "<endConditionOutput>\nNo new commit since abc123\n</endConditionOutput>",
      '<responseTail omitted="start" omittedBytes="40">\nI couldn\'t complete the implementation in this turn.\n</responseTail>',
    ])
      assert.ok(full.includes(fragment), `missing ${fragment}: ${full}`);

    // Summary detail keeps the label, so the response is never presented as
    // the reply to the step's own prompt, but spends no bytes on the rest.
    const summary = retried("summary");
    assert.ok(
      summary.includes(
        '<step index="3" detail="summary" attempt="2" attempts="2">'
      ),
      summary
    );
    assert.ok(!summary.includes("<earlierAttempts"), summary);
    assert.ok(!summary.includes("<attemptPrompt"), summary);
  });

  test("renders summary as a bounded text projection with prompt head and net files", () => {
    const prompt = `head\n${"p".repeat(PRIOR_CONTEXT_LIMITS.PROMPT_HEAD_BYTES + 32)}`;
    const response = `${"r".repeat(PRIOR_CONTEXT_LIMITS.OUTPUT_TAIL_BYTES + 24)}\nconclusion`;
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: "prompt",
        detail: "summary",
        prompt,
        transcript: [
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.THINKING,
            text: "omit thinking",
          },
          { kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.TEXT, text: response },
          {
            kind: PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.COMMAND,
            command: "omit command",
            exitCode: 0,
            output: { text: "omit output" },
          },
        ],
        filesChanged: [
          { path: "src/added.ts", operation: "created", added: 2, removed: 0 },
        ],
      },
    ]);

    assert.ok(xml.includes('<step index="1" detail="summary">'));
    assert.ok(
      xml.includes(
        `<prompt omitted="end" omittedBytes="${Buffer.byteLength(prompt) - PRIOR_CONTEXT_LIMITS.PROMPT_HEAD_BYTES}">`
      )
    );
    assert.ok(
      xml.includes(
        `<response omitted="start" omittedBytes="${Buffer.byteLength(response) - PRIOR_CONTEXT_LIMITS.OUTPUT_TAIL_BYTES}">`
      )
    );
    assert.ok(xml.includes("conclusion"));
    assert.ok(xml.includes("Added src/added.ts +2\n"), xml);
    assert.ok(!xml.includes("omit thinking"));
    assert.ok(!xml.includes("omit command"));
  });

  test("caps a summary script step's output by the script tail, not the text tail", () => {
    const stdout = `${"s".repeat(PRIOR_CONTEXT_LIMITS.SCRIPT_OUTPUT_TAIL_BYTES + 40)}\nlast`;
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: "script",
        detail: "summary",
        scriptOutput: { command: "npm test", stdout, stderr: "", exitCode: 0 },
      },
    ]);

    assert.ok(
      xml.includes(
        `<stdout omitted="start" omittedBytes="${Buffer.byteLength(stdout) - PRIOR_CONTEXT_LIMITS.SCRIPT_OUTPUT_TAIL_BYTES}">`
      ),
      xml.slice(0, 300)
    );
  });

  test("omits the earliest whole summary steps once the summary budget is spent", () => {
    const stepText = "r".repeat(PRIOR_CONTEXT_LIMITS.OUTPUT_TAIL_BYTES);
    const stepCount =
      Math.ceil(
        PRIOR_CONTEXT_LIMITS.SUMMARY_BUDGET_BYTES /
          PRIOR_CONTEXT_LIMITS.OUTPUT_TAIL_BYTES
      ) + 3;
    const fullText = "f".repeat(PRIOR_CONTEXT_LIMITS.SUMMARY_BUDGET_BYTES);
    const xml = buildPriorContextXmlFromItems([
      {
        index: 0,
        stepKind: "prompt",
        name: "full step",
        text: fullText,
        detail: "full",
      },
      ...Array.from({ length: stepCount }, (_, offset) => ({
        index: offset + 1,
        stepKind: "prompt" as const,
        name: `step ${offset + 1}`,
        prompt: `prompt ${offset + 1}`,
        text: stepText,
        detail: "summary" as const,
      })),
    ]);

    // Full-detail steps are neither counted nor omitted.
    assert.ok(xml.includes(fullText));
    // The earliest summary step is replaced whole, keeping its identity.
    assert.match(
      xml,
      /<step index="2" name="step 1" detail="summary" omitted="all" omittedBytes="\d+"\/>/
    );
    // The latest summary step is always kept.
    assert.ok(xml.includes(`<prompt>\nprompt ${stepCount}\n</prompt>`));
    const keptSummaryBytes = [
      ...xml.matchAll(/<step [^>]*detail="summary"[^/>]*>[\s\S]*?<\/step>/g),
    ].reduce((sum, [step]) => sum + Buffer.byteLength(step), 0);
    assert.ok(keptSummaryBytes <= PRIOR_CONTEXT_LIMITS.SUMMARY_BUDGET_BYTES);
    // Only as many steps as needed are omitted: one more would have fit.
    const omittedCount = [...xml.matchAll(/omitted="all"/g)].length;
    assert.ok(omittedCount > 0 && omittedCount < stepCount);
    assert.ok(
      keptSummaryBytes + Buffer.byteLength(stepText) >
        PRIOR_CONTEXT_LIMITS.SUMMARY_BUDGET_BYTES
    );
  });

  test("budgets final-step passes after queue steps without changing display order", () => {
    const text = "s".repeat(PRIOR_CONTEXT_LIMITS.OUTPUT_TAIL_BYTES);
    const queueItems = Array.from({ length: 30 }, (_, index) => ({
      index,
      stepKind: STEP_TYPES.PROMPT,
      name: `queue ${index}`,
      text,
      detail: "summary" as const,
    }));
    const finalItems = Array.from({ length: 3 }, (_, index) => ({
      index,
      stepKind: STEP_TYPES.PROMPT,
      name: `pass ${index}`,
      text,
      detail: "summary" as const,
      type: PRIOR_CONTEXT_ITEM_TYPES.FINAL_STEP,
    }));
    const xml = buildPriorContextXmlFromItems([...queueItems, ...finalItems]);

    assert.match(xml, /<step index="1" name="queue 0"[^>]*omitted="all"/);
    assert.match(xml, /<step index="3" type="finalStep" name="pass 2"[^>]*>/);
    assert.ok(!xml.includes('name="pass 2" detail="summary" omitted="all"'));
    assert.ok(xml.indexOf('name="pass 0"') < xml.indexOf('name="queue 1"'));
  });

  test("budgets addressed run summaries before current-run summaries", () => {
    const text = "s".repeat(PRIOR_CONTEXT_LIMITS.OUTPUT_TAIL_BYTES);
    const xml = buildPriorContextXmlFromItems([
      ...Array.from({ length: 27 }, (_, index) => ({
        index,
        stepKind: STEP_TYPES.PROMPT,
        name: `addressed ${index}`,
        text,
        detail: "summary" as const,
        importedRun: true,
      })),
      {
        index: 0,
        stepKind: "prompt",
        name: "current",
        text,
        detail: "summary",
      },
    ]);

    assert.match(xml, /name="addressed 0"[^>]*omitted="all"/);
    assert.ok(xml.includes('name="current" detail="summary"'));
  });

  test("maps inline references to the resolver's canonical context selectors", () => {
    const local = PRIOR_CONTEXT_SCOPES.LOCAL;
    assert.strictEqual(
      inlinePriorContextRefToPriorContext({ kind: "previous", scope: local }),
      "previous"
    );
    assert.deepStrictEqual(
      inlinePriorContextRefToPriorContext({
        kind: "previous",
        count: 3,
        scope: local,
      }),
      {
        previous: 3,
      }
    );
    assert.strictEqual(
      inlinePriorContextRefToPriorContext({ kind: "finalStep", scope: local }),
      "finalStepPrevious"
    );
    assert.deepStrictEqual(
      inlinePriorContextRefToPriorContext({
        kind: "step",
        indices: [1, 3],
        scope: local,
      }),
      [1, 3]
    );
  });

  test("maps a parent-scoped reference to { parent } so no local selector reads it", () => {
    const parent = PRIOR_CONTEXT_SCOPES.PARENT;
    assert.deepStrictEqual(
      inlinePriorContextRefToPriorContext({ kind: "previous", scope: parent }),
      { parent: "previous" }
    );
    assert.deepStrictEqual(
      inlinePriorContextRefToPriorContext({
        kind: "step",
        indices: [2],
        scope: parent,
      }),
      { parent: [2] }
    );
    const merged = mergePriorContextReferences(
      [
        inlinePriorContextRefToPriorContext({
          kind: "all",
          scope: parent,
        }),
      ],
      5
    );
    assert.deepStrictEqual(merged.queueIndices, []);
    assert.deepStrictEqual(merged.contexts, []);
  });
});
