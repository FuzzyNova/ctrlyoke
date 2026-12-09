import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test } from "mocha";
import type { CliEvent, UniversalCliOutput } from "../../types/CliOutputTypes";
import { CLI_EVENT_TYPES } from "../../types/DashboardConstants";
import { HeadlessLogTail } from "../../core/harness/shared/HeadlessLogTail";
import { AntigravityHarnessAdapter } from "../../core/harness/antigravity/AntigravityHarnessAdapter";
import { CodexHarnessAdapter } from "../../core/harness/codex/CodexHarnessAdapter";
import { QwenHarnessAdapter } from "../../core/harness/qwen/QwenHarnessAdapter";
import { QWEN_EVENT_TYPES } from "../../core/harness/qwen/QwenProtocolConstants";
import { SubagentSourceFollower } from "../../core/harness/shared/SubagentSourceFollower";
import type {
  BaseCliEvent,
  ILogParser,
} from "../../core/harness/shared/interfaces/ILogParser";

function createParser(options?: {
  discoveries?: Array<string | null>;
  reads?: BaseCliEvent[][];
  extractedSessionId?: string;
}) {
  const discoveries = [...(options?.discoveries ?? ["session.log"])].reverse();
  const reads = [...(options?.reads ?? [[]])].reverse();
  const discoveryArguments: Array<{
    prompt: string;
    start: Date;
    sessionId?: string;
  }> = [];
  let readCount = 0;
  const parser = {
    discoverSessionLog: async (
      prompt: string,
      start: Date,
      sessionId?: string
    ) => {
      discoveryArguments.push({ prompt, start, sessionId });
      return discoveries.pop() ?? null;
    },
    readNewLines: async () => {
      readCount += 1;
      return reads.pop() ?? [];
    },
    extractTimestamp: () => null,
    extractSessionId: () => options?.extractedSessionId ?? null,
    extractStructuredEventsFromEvent: (event: BaseCliEvent) =>
      event.type === CLI_EVENT_TYPES.TEXT
        ? ([
            {
              type: "text" as const,
              data: { text: String(event.text) },
            },
          ] as CliEvent[])
        : event.type === "file_change"
          ? ([
              {
                type: CLI_EVENT_TYPES.FILE_EDIT,
                data: {
                  path: "src/live.ts",
                  structuredPatch: [
                    {
                      oldStart: 1,
                      oldLines: 1,
                      newStart: 1,
                      newLines: 1,
                      lines: ["-before", "+after"],
                    },
                  ],
                },
              },
            ] as CliEvent[])
          : [],
    extractResponse: (events: BaseCliEvent[]) =>
      ({
        events: [],
        metadata: { eventCount: events.length },
      }) as UniversalCliOutput,
    isComplete: () => false,
    extractContentFromEvent: () => undefined,
    formatStatistics: () => "",
  } as unknown as ILogParser;

  return { parser, discoveryArguments, getReadCount: () => readCount };
}

function waitFor(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class TrackingSubagentSourceFollower extends SubagentSourceFollower {
  stopped = false;

  override stop(): void {
    this.stopped = true;
    super.stop();
  }
}

/**
 * A parser whose prompt-text fallback (no session ID) never matches and only
 * ends when its signal aborts, like a real fallback that cannot find the
 * prompt; with a session ID it finds the log at once.
 */
function createStalledFallbackParser() {
  const calls: Array<{ sessionId?: string; signal?: AbortSignal }> = [];
  const parser = {
    discoverSessionLog: (
      _prompt: string,
      _start: Date,
      sessionId?: string,
      signal?: AbortSignal
    ) => {
      calls.push({ sessionId, signal });
      if (sessionId) {
        return Promise.resolve("session.log");
      }
      return new Promise<string | null>((resolve) => {
        signal?.addEventListener("abort", () => resolve(null), { once: true });
      });
    },
    readNewLines: async () => [],
    extractTimestamp: () => null,
    extractSessionId: () => null,
    extractStructuredEventsFromEvent: () => [],
  } as unknown as ILogParser;
  return { parser, calls };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for condition");
    }
    await waitFor(1);
  }
}

suite("HeadlessLogTail", () => {
  test("a stdout session ID cuts short a discovery already running without one", async () => {
    // Regression: the ID was parsed inside the tick queue, behind a prompt-text
    // discovery that retried for ~85 s per queued tick, so a headless Codex
    // run streamed nothing for minutes.
    const provider = new CodexHarnessAdapter();
    const fake = createStalledFallbackParser();
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: (chunk) =>
        provider.extractSessionIdFromStdout(chunk),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 60_000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk('{"id":0,"result":{}}\n');
    await waitUntil(() => fake.calls.length === 1);
    assert.strictEqual(fake.calls[0].sessionId, undefined);

    tail.onStdoutChunk('{"id":2,"result":{"thread":{"id":"thread-early"}}}\n');
    assert.strictEqual(fake.calls[0].signal?.aborted, true);
    await waitUntil(() => tail.getResult().logPath !== undefined);

    assert.strictEqual(fake.calls[1].sessionId, "thread-early");
    assert.strictEqual(tail.getResult().logPath, "session.log");
    await tail.finish();
  });

  test("a control-channel session ID cuts short a discovery already running without one", async () => {
    const fake = createStalledFallbackParser();
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 60_000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("startup noise\n");
    await waitUntil(() => fake.calls.length === 1);

    tail.setResolvedSessionId("thread-from-channel");
    assert.strictEqual(fake.calls[0].signal?.aborted, true);
    // No further stdout: the resolution itself queues the next read.
    await waitUntil(() => tail.getResult().logPath !== undefined);

    assert.strictEqual(fake.calls[1].sessionId, "thread-from-channel");
    await tail.finish();
  });

  test("Qwen headless stdout result usage overrides log accumulation", async () => {
    const fixtureRoot = path.resolve(
      __dirname,
      "../../../src/test/fixtures/qwen"
    );
    const stdout = fs.readFileSync(
      path.join(fixtureRoot, "headless-golden.stdout.jsonl"),
      "utf8"
    );
    const sessionEvents = fs
      .readFileSync(
        path.join(fixtureRoot, "headless-golden.session.jsonl"),
        "utf8"
      )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as BaseCliEvent);
    const provider = new QwenHarnessAdapter();
    provider.buildHeadlessArgs([], "prompt");
    const fake = createParser({ reads: [sessionEvents] });
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      onStdoutChunkObserved: provider.observeHeadlessStdout.bind(provider),
      onStdoutEnded: provider.finishHeadlessStdout.bind(provider),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk(stdout);
    const { events } = await tail.finish();
    const output = provider.logParser.extractResponse(events);
    const resultUsage = JSON.parse(
      stdout
        .split("\n")
        .find((line) => JSON.parse(line).type === QWEN_EVENT_TYPES.RESULT)!
    ).usage;

    assert.strictEqual(
      output.metadata.usage?.inputTokens,
      resultUsage.input_tokens
    );
    assert.strictEqual(
      output.metadata.usage?.outputTokens,
      resultUsage.output_tokens
    );
    assert.strictEqual(
      output.metadata.usage?.totalTokens,
      resultUsage.total_tokens
    );
    assert.strictEqual(
      output.metadata.usage?.cachedInputTokens,
      resultUsage.cache_read_input_tokens
    );
    assert.strictEqual(output.metadata.usage?.totalConfidence, "provider");
  });

  test("reads the log on each stdout tick and streams parsed events", async () => {
    const event = { type: "text", text: "from log" };
    const fake = createParser({ reads: [[], [event]] });
    const streamed: CliEvent[] = [];
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      onStreamingEvents: (events) => streamed.push(...events),
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("stdout tick");
    const result = await tail.finish();

    assert.deepStrictEqual(result.events, [event]);
    assert.deepStrictEqual(streamed, [
      { type: "text", data: { text: "from log" } },
    ]);
    assert.strictEqual(fake.getReadCount() >= 2, true);
  });

  test("defers stopping subagent following until the response collector drains", async () => {
    const fake = createParser();
    const follower = new TrackingSubagentSourceFollower();
    Object.assign(fake.parser, { getSubagentFollower: () => follower });
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      onStreamingEvents: () => {},
      deferSubagentFollowerStop: true,
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 1,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    await tail.finish();
    assert.strictEqual(follower.stopped, false);

    follower.stop();
    assert.strictEqual(follower.stopped, true);
  });

  test("attributes the echoed prompt to dispatch instead of a human steer", async () => {
    const echoed = { type: "user", text: "prompt" };
    const typed = { type: "user", text: "typed mid-turn" };
    const fake = createParser({ reads: [[echoed, typed]] });
    Object.assign(fake.parser, {
      classifyUserEvent: (
        event: BaseCliEvent,
        ctx: { dispatchedPromptText?: string }
      ) =>
        event.text === ctx.dispatchedPromptText
          ? "injected-prompt"
          : "human-steer",
      extractUserSteerText: (event: BaseCliEvent) => String(event.text),
    });
    const streamed: CliEvent[] = [];
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      onStreamingEvents: (events) => streamed.push(...events),
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("stdout tick");
    await tail.finish();

    assert.deepStrictEqual(
      streamed
        .filter((event) => event.type === CLI_EVENT_TYPES.USER_STEER)
        .map((event) => (event.data as { text: string }).text),
      ["typed mid-turn"]
    );
  });

  test("captures a Codex session ID split across stdout chunks", async () => {
    const provider = new CodexHarnessAdapter();
    const fake = createParser({ discoveries: [null, "session.log"] });
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: (chunk) =>
        provider.extractSessionIdFromStdout(chunk),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk('{"type":"thread.started","thread_id":"thread-from-');
    tail.onStdoutChunk('stdout"}\n');

    const result = await tail.finish();

    assert.strictEqual(result.sessionId, "thread-from-stdout");
    assert.strictEqual(
      fake.discoveryArguments[1].sessionId,
      "thread-from-stdout"
    );
  });

  test("captures a complete session-ID record on its stdout chunk", async () => {
    const provider = new CodexHarnessAdapter();
    const fake = createParser();
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: (chunk) =>
        provider.extractSessionIdFromStdout(chunk),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk('{"type":"thread.started","thread_id":"same-chunk"}\n');
    const result = await tail.finish();

    assert.strictEqual(result.sessionId, "same-chunk");
    assert.strictEqual(fake.discoveryArguments[0].sessionId, "same-chunk");
  });

  test("flushes an unterminated stdout tail during finish", async () => {
    const record = '{"type":"thread.started","thread_id":"at-exit"}';
    let extractionCalls = 0;
    const fake = createParser({ discoveries: [null, "session.log"] });
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: (chunk) => {
        extractionCalls += 1;
        return extractionCalls === 2 && chunk === record
          ? "at-exit"
          : undefined;
      },
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk(record);
    const result = await tail.finish();

    assert.strictEqual(result.sessionId, "at-exit");
    assert.strictEqual(extractionCalls, 2);
    assert.strictEqual(fake.discoveryArguments[1].sessionId, "at-exit");
  });

  test("keeps the carry bounded and does not corrupt a later match", async () => {
    const provider = new CodexHarnessAdapter();
    const fake = createParser();
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: (chunk) =>
        provider.extractSessionIdFromStdout(chunk),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("not a JSON record");
    tail.onStdoutChunk(
      '\n{"type":"thread.started","thread_id":"later-match"}\n'
    );
    const result = await tail.finish();

    assert.strictEqual(result.sessionId, "later-match");
  });

  test("captures a complete record before a partial following record", async () => {
    const provider = new CodexHarnessAdapter();
    const fake = createParser();
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: (chunk) =>
        provider.extractSessionIdFromStdout(chunk),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk(
      '{"type":"thread.started","thread_id":"complete-first"}\n{"type":"turn.started"'
    );
    const result = await tail.finish();

    assert.strictEqual(result.sessionId, "complete-first");
  });

  test("queues a log read for a chunk without a complete record", async () => {
    const fake = createParser({ reads: [[], [], []] });
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: (chunk) =>
        chunk.includes("complete record\n")
          ? "session-from-second-chunk"
          : undefined,
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("incomplete record");
    tail.onStdoutChunk("complete record\n");
    await tail.finish();

    // One read per stdout chunk plus the post-exit discovery read. If the
    // first chunk were dropped because it had no complete record, this would
    // be only two.
    assert.strictEqual(fake.getReadCount(), 3);
  });

  test("delivers log-sourced file diffs before headless completion", async () => {
    const logSourcedProviders = [
      new CodexHarnessAdapter(),
      new AntigravityHarnessAdapter(),
      new QwenHarnessAdapter(),
    ];

    for (const provider of logSourcedProviders) {
      assert.strictEqual(provider.headlessSource, "log");

      const fake = createParser({
        reads: [[{ type: "file_change" }]],
      });
      let runCompleted = false;
      let streamedBeforeCompletion = false;
      const tail = new HeadlessLogTail({
        parser: fake.parser,
        promptText: "prompt",
        startTime: new Date(),
        onStreamingEvents: (events) => {
          assert.strictEqual(runCompleted, false);
          assert.deepStrictEqual(
            events.map((event) => event.type),
            [CLI_EVENT_TYPES.FILE_EDIT]
          );
          streamedBeforeCompletion = true;
        },
        idlePollIntervalMs: 1000,
        drainDeadlineMs: 2,
        drainPollIntervalMs: 1,
      });

      await tail.start();
      tail.onStdoutChunk("stdout clock tick");
      await waitFor(5);

      // Asserted before finish() so a regression that defers diffs to the
      // post-exit drain fails here. Streaming the diff mid-run is the entire
      // payoff of log-sourcing.
      assert.strictEqual(
        streamedBeforeCompletion,
        true,
        `${provider.config.displayName} should stream its file diff before completion`
      );

      await tail.finish();
      runCompleted = true;
    }
  });

  test("uses the idle backstop when stdout goes quiet", async () => {
    const event = { type: "text", text: "during tool call" };
    const fake = createParser({ reads: [[], [event]] });
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 2,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    await waitFor(8);
    const result = await tail.finish();

    assert.deepStrictEqual(result.events, [event]);
  });

  test("retries discovery and performs a post-exit fallback read", async () => {
    const event = { type: "text", text: "after exit" };
    const fake = createParser({
      discoveries: [null, "session.log"],
      reads: [[event]],
    });
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    // The in-flight tick misses (the log does not exist yet); the post-exit
    // retry is what recovers the events.
    tail.onStdoutChunk("stdout tick");
    const result = await tail.finish();

    assert.deepStrictEqual(result.events, [event]);
    assert.strictEqual(fake.discoveryArguments.length >= 2, true);
  });

  test("supports provider-owned session-ID discovery without stdout markers", async () => {
    const fake = createParser({ discoveries: ["session.log"] });
    const startTime = new Date();
    let providerCalls = 0;
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime,
      workspaceRoot: "workspace",
      extractSessionIdFromLogs: async (prompt, start, workspace) => {
        providerCalls += 1;
        assert.strictEqual(prompt, "prompt");
        assert.strictEqual(start, startTime);
        assert.strictEqual(workspace, "workspace");
        return "provider-session";
      },
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("activity\n");
    const result = await tail.finish();

    assert.strictEqual(providerCalls, 1);
    assert.strictEqual(result.sessionId, "provider-session");
    assert.strictEqual(
      fake.discoveryArguments[0].sessionId,
      "provider-session"
    );
  });

  test("does not resolve a provider session ID before the process spawns", async () => {
    // Antigravity resolves its ID from a workspace-keyed cache with no
    // timestamp, so a pre-spawn lookup can only ever see the *previous* run and
    // would latch that stale session for this run's entire duration.
    const fake = createParser({ discoveries: ["session.log"] });
    let providerCalls = 0;
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      workspaceRoot: "workspace",
      extractSessionIdFromLogs: async () => {
        providerCalls += 1;
        return providerCalls === 1 ? "fresh-session" : "unexpected";
      },
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();

    assert.strictEqual(
      providerCalls,
      0,
      "start() must not perform a session lookup before spawn"
    );
    assert.strictEqual(fake.discoveryArguments.length, 0);

    tail.onStdoutChunk("first activity\n");
    const result = await tail.finish();

    assert.strictEqual(providerCalls, 1);
    assert.strictEqual(result.sessionId, "fresh-session");
  });

  test("still performs an initial read when the session ID is already known", async () => {
    const fake = createParser({ discoveries: ["session.log"] });
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      resolvedSessionId: "resumed-session",
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    await waitFor(1);

    assert.strictEqual(fake.discoveryArguments.length, 1);
    assert.strictEqual(fake.discoveryArguments[0].sessionId, "resumed-session");
    await tail.finish();
  });

  test("does not block the spawn on a resumed session's initial read", async () => {
    // A resumed session's log can only be touched once the harness relaunches,
    // and Codex's discovery helper insists the file be newer than startTime —
    // so awaiting the initial read polls out the parser's whole retry budget
    // (~3 minutes observed) while the caller waits to spawn the very process
    // that would satisfy it. This test hangs rather than fails on regression:
    // discovery never resolves until the assertions have run.
    let discoveryStarted = false;
    let releaseDiscovery: () => void = () => {};
    const blockedDiscovery = new Promise<string>((resolve) => {
      releaseDiscovery = () => resolve("session.log");
    });
    const parser = {
      discoverSessionLog: () => {
        discoveryStarted = true;
        return blockedDiscovery;
      },
      readNewLines: async () => [],
      extractTimestamp: () => null,
      extractSessionId: () => null,
      extractStructuredEventsFromEvent: () => [],
    } as unknown as ILogParser;

    const tail = new HeadlessLogTail({
      parser,
      promptText: "prompt",
      startTime: new Date(),
      resolvedSessionId: "resumed-session",
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    await waitFor(1);

    assert.strictEqual(
      discoveryStarted,
      true,
      "the initial read should still be queued, just not awaited"
    );

    releaseDiscovery();
    await tail.finish();
  });

  test("aborts session-log discovery when the run is abandoned", async () => {
    // Regression: a stopped run's discovery kept retrying for two minutes past
    // the workflow instance that owned it, and the process it was waiting for
    // then launched with no owner — editing the workspace alongside the next
    // run and delivering its completion to whatever instance was live.
    const signals: Array<AbortSignal | undefined> = [];
    const parser = {
      discoverSessionLog: (
        _prompt: string,
        _start: Date,
        _sessionId?: string,
        signal?: AbortSignal
      ) =>
        new Promise<string | null>((resolve) => {
          signals.push(signal);
          signal?.addEventListener("abort", () => resolve(null), {
            once: true,
          });
        }),
      readNewLines: async () => [],
      extractTimestamp: () => null,
      extractSessionId: () => null,
      extractStructuredEventsFromEvent: () => [],
    } as unknown as ILogParser;

    const tail = new HeadlessLogTail({
      parser,
      promptText: "prompt",
      startTime: new Date(),
      resolvedSessionId: "resumed-session",
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    await waitFor(1);
    assert.strictEqual(signals.length, 1);
    assert.strictEqual(signals[0]?.aborted, false);

    tail.abort();
    assert.strictEqual(signals[0]?.aborted, true);

    // finish() must not re-open discovery for an abandoned run, or the abort
    // buys nothing: the post-exit read would start a fresh retry budget.
    const result = await tail.finish();
    assert.strictEqual(signals.length, 1);
    assert.strictEqual(result.logPath, undefined);
  });

  test("gives the post-exit read a fresh budget on a normal exit", async () => {
    const event = { type: "text", text: "after exit" };
    const fake = createParser({
      discoveries: [null, "session.log"],
      reads: [[event]],
    });
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      resolvedSessionId: "resumed-session",
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    await waitFor(1);
    const result = await tail.finish();

    assert.deepStrictEqual(result.events, [event]);
    assert.strictEqual(result.logPath, "session.log");
  });

  test("does not block process startup while waiting for a stdout session ID", async () => {
    const fake = createParser({ discoveries: ["session.log"] });
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: () => "thread-from-stdout",
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();

    assert.strictEqual(fake.discoveryArguments.length, 0);
    tail.onStdoutChunk(
      '{"type":"thread.started","thread_id":"thread-from-stdout"}\n'
    );
    await tail.finish();
    assert.strictEqual(
      fake.discoveryArguments[0].sessionId,
      "thread-from-stdout"
    );
  });

  test("reports a stdout session ID as soon as it resolves", async () => {
    const fake = createParser({ discoveries: ["session.log"] });
    let resolvedSessionId: string | undefined;
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: () => "thread-from-stdout",
      onSessionIdResolved: (sessionId) => {
        resolvedSessionId = sessionId;
      },
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("thread.started\n");

    assert.strictEqual(resolvedSessionId, "thread-from-stdout");
    await tail.finish();
  });

  test("reports a session ID found by log discovery before finish", async () => {
    const fake = createParser({ discoveries: ["session.log"] });
    const resolved: string[] = [];
    let finished = false;
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromLogs: async () => "thread-from-log-discovery",
      onSessionIdResolved: (sessionId) => {
        assert.strictEqual(finished, false);
        resolved.push(sessionId);
      },
      onStreamingEvents: () => {},
      idlePollIntervalMs: 60_000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("start\n");
    await waitUntil(() => resolved.length > 0);
    finished = true;
    await tail.finish();

    assert.deepStrictEqual(resolved, ["thread-from-log-discovery"]);
  });

  test("reports a session ID extracted from log entries before finish", async () => {
    const event: BaseCliEvent = { type: CLI_EVENT_TYPES.TEXT, text: "hello" };
    const fake = createParser({
      discoveries: ["session.log"],
      reads: [[event]],
      extractedSessionId: "thread-from-log-entry",
    });
    const resolved: string[] = [];
    let finished = false;
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      onSessionIdResolved: (sessionId) => {
        assert.strictEqual(finished, false);
        resolved.push(sessionId);
      },
      onStreamingEvents: () => {},
      idlePollIntervalMs: 60_000,
      drainDeadlineMs: 0,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("start\n");
    await waitUntil(() => resolved.length > 0);
    finished = true;
    await tail.finish();

    assert.deepStrictEqual(resolved, ["thread-from-log-entry"]);
  });

  test("observes every stdout chunk after the session ID is known", async () => {
    const fake = createParser({ discoveries: ["session.log"] });
    const observed: string[] = [];
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: () => "thread-from-stdout",
      onStdoutChunkObserved: (chunk) => observed.push(chunk),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("init event");
    tail.onStdoutChunk("terminal result event");
    await tail.finish();

    assert.deepStrictEqual(observed, ["init event", "terminal result event"]);
  });

  test("signals stdout end once, after observed chunks", async () => {
    const fake = createParser({ discoveries: ["session.log"] });
    const calls: string[] = [];
    const tail = new HeadlessLogTail({
      parser: fake.parser,
      promptText: "prompt",
      startTime: new Date(),
      extractSessionIdFromStdout: () => "thread-from-stdout",
      onStdoutChunkObserved: (chunk) => calls.push(chunk),
      onStdoutEnded: () => calls.push("ended"),
      onStreamingEvents: () => {},
      idlePollIntervalMs: 1000,
      drainDeadlineMs: 2,
      drainPollIntervalMs: 1,
    });

    await tail.start();
    tail.onStdoutChunk("unterminated result");
    await tail.finish();
    await tail.finish();

    assert.deepStrictEqual(calls, ["unterminated result", "ended"]);
  });
});
