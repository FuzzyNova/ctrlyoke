import * as assert from "assert";
import { suite, test } from "mocha";
import {
  UpdateCheckClient,
  UpdateCheckClientError,
  UPDATE_CHECK_REGISTRY_URL,
} from "../../utils/UpdateCheckClient";

suite("UpdateCheckClient", () => {
  const response = (
    body: string,
    status = 200,
    contentLength?: string
  ): Response =>
    ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(
        contentLength ? { "content-length": contentLength } : {}
      ),
      text: async () => body,
    }) as Response;

  test("requests the exact registry URL with no custom headers and validates the release", async () => {
    let calledUrl: unknown;
    let calledInit: RequestInit | undefined;
    const client = new UpdateCheckClient(
      async (url, init) => {
        calledUrl = url;
        calledInit = init;
        return response('{"version":"1.2.3","engines":{"node":">=22.12.0"}}');
      },
      () => new AbortController().signal
    );
    assert.deepStrictEqual(await client.fetchLatest(), {
      version: "1.2.3",
      nodeEngine: ">=22.12.0",
    });
    assert.strictEqual(calledUrl, UPDATE_CHECK_REGISTRY_URL);
    assert.deepStrictEqual(calledInit?.headers, {});
    assert.ok(calledInit?.signal);
  });

  test("surfaces HTTP failure, timeout and malformed or oversized responses", async () => {
    await assert.rejects(
      new UpdateCheckClient(async () => response("", 503)).fetchLatest(),
      UpdateCheckClientError
    );
    const timedOut = new AbortController();
    timedOut.abort(new Error("timed out"));
    await assert.rejects(
      new UpdateCheckClient(
        async (_url, init) => {
          assert.strictEqual(init?.signal?.aborted, true);
          throw new Error("timed out");
        },
        () => timedOut.signal
      ).fetchLatest(),
      /timed out/
    );
    await assert.rejects(
      new UpdateCheckClient(async () => response("not-json")).fetchLatest(),
      /valid JSON/
    );
    await assert.rejects(
      new UpdateCheckClient(async () =>
        response("{}", 200, "20000")
      ).fetchLatest(),
      /too large/
    );
    await assert.rejects(
      new UpdateCheckClient(async () =>
        response('{"version":"1.2.0"}')
      ).fetchLatest(),
      /engines.node/
    );
  });
});
