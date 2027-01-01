import * as assert from "assert";
import { DashboardMessageRouter } from "../../ui/DashboardMessageRouter";
import type { ServerUpdateControl } from "../../core/HostPorts";
import type { ServerUpdateState } from "../../types/ServerUpdateTypes";
import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_PREFLIGHT_REASONS,
  SERVER_UPDATE_STATUSES,
} from "../../types/ServerUpdateTypes";
import { MESSAGE_TYPES } from "../../types/DashboardConstants";

class FakeServerUpdate implements ServerUpdateControl {
  state: ServerUpdateState = { status: SERVER_UPDATE_STATUSES.IDLE };
  listener?: (state: ServerUpdateState) => void;
  calls: string[] = [];
  updatePromise: Promise<ServerUpdateState> = Promise.resolve(this.state);

  getState() {
    return this.state;
  }
  subscribe(listener: (state: ServerUpdateState) => void) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }
  canRestart() {
    return true;
  }
  async preflight() {
    this.calls.push("preflight");
    return {
      possible: false as const,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_WRITABLE,
    };
  }
  updateAndRestart(options?: { whenIdle?: boolean }) {
    this.calls.push(`update:${String(options?.whenIdle)}`);
    return this.updatePromise;
  }
  restartToFinishUpdate(options?: { whenIdle?: boolean }) {
    this.calls.push(`restart:${String(options?.whenIdle)}`);
    return this.updatePromise;
  }
  cancelWaiting() {
    this.calls.push("cancel");
    return true;
  }
  dismissFailure() {
    this.calls.push("dismiss");
    return true;
  }
}

function makeRouter(
  serverUpdate?: ServerUpdateControl,
  broadcast: unknown[] = []
) {
  return new DashboardMessageRouter(
    (message) => broadcast.push(message),
    {} as any,
    {} as any,
    () => undefined,
    {} as any,
    { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} },
    undefined,
    undefined,
    {
      actions: { openWorkspaceTarget: async () => ({ status: "unsupported" }) },
      getNamedRoots: () => [],
      serverUpdate,
    }
  );
}

suite("Server update dashboard routing", () => {
  test("routes start, cancel, dismiss and private details requests", async () => {
    const service = new FakeServerUpdate();
    const router = makeRouter(service);
    const replies: unknown[] = [];
    const ctx = { postMessage: (message: unknown) => replies.push(message) };
    await router.route({
      type: MESSAGE_TYPES.START_SERVER_UPDATE,
      operation: SERVER_UPDATE_OPERATIONS.UPDATE,
      whenIdle: true,
    });
    await router.route({
      type: MESSAGE_TYPES.START_SERVER_UPDATE,
      operation: SERVER_UPDATE_OPERATIONS.RESTART,
      whenIdle: false,
    });
    await router.route({ type: MESSAGE_TYPES.CANCEL_SERVER_UPDATE_WAIT });
    await router.route({ type: MESSAGE_TYPES.DISMISS_SERVER_UPDATE_FAILURE });
    await router.route(
      { type: MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS, requestId: "ask-1" },
      ctx
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepStrictEqual(service.calls, [
      "update:true",
      "restart:false",
      "cancel",
      "dismiss",
      "preflight",
    ]);
    assert.deepStrictEqual(replies, [
      {
        type: MESSAGE_TYPES.SERVER_UPDATE_DETAILS,
        requestId: "ask-1",
        preflight: {
          possible: false,
          reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_WRITABLE,
        },
        canRestart: true,
        runningWorkflows: 0,
        openTerminals: 0,
      },
    ]);
    router.dispose();
  });

  test("reuses the preflight when only the counts are asked again", async () => {
    const service = new FakeServerUpdate();
    const router = makeRouter(service);
    const replies: unknown[] = [];
    const ctx = { postMessage: (message: unknown) => replies.push(message) };
    const ask = (requestId: string, reusePreflight?: boolean) =>
      router.route(
        {
          type: MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS,
          requestId,
          reusePreflight,
        },
        ctx
      );
    // Nothing to reuse yet, so the first one runs it.
    await ask("first", true);
    await ask("again", true);
    await ask("full");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepStrictEqual(service.calls, ["preflight", "preflight"]);
    assert.strictEqual(replies.length, 3);
    router.dispose();
  });

  test("rejects malformed starts and never forwards a smuggled version", async () => {
    const service = new FakeServerUpdate();
    const router = makeRouter(service);
    for (const message of [
      {
        type: MESSAGE_TYPES.START_SERVER_UPDATE,
        operation: "other",
        whenIdle: true,
      },
      {
        type: MESSAGE_TYPES.START_SERVER_UPDATE,
        operation: SERVER_UPDATE_OPERATIONS.UPDATE,
        whenIdle: "yes",
      },
      {
        type: MESSAGE_TYPES.START_SERVER_UPDATE,
        operation: SERVER_UPDATE_OPERATIONS.UPDATE,
        whenIdle: true,
        version: "99.0.0",
      },
    ])
      await router.route(message);
    assert.deepStrictEqual(service.calls, []);
    router.dispose();
  });

  test("does not await a long install on the shared route queue", async () => {
    const service = new FakeServerUpdate();
    let finish!: () => void;
    service.updatePromise = new Promise((resolve) => {
      finish = () => resolve(service.state);
    });
    const router = makeRouter(service);
    await router.route({
      type: MESSAGE_TYPES.START_SERVER_UPDATE,
      operation: SERVER_UPDATE_OPERATIONS.UPDATE,
      whenIdle: false,
    });
    await router.route({ type: MESSAGE_TYPES.CANCEL_SERVER_UPDATE_WAIT });
    assert.deepStrictEqual(service.calls, ["update:false", "cancel"]);
    finish();
    router.dispose();
  });

  test("broadcasts state changes and unsubscribes on dispose", () => {
    const service = new FakeServerUpdate();
    const broadcast: unknown[] = [];
    const router = makeRouter(service, broadcast);
    service.listener?.({ status: SERVER_UPDATE_STATUSES.IDLE });
    assert.deepStrictEqual(broadcast, [
      {
        type: MESSAGE_TYPES.SERVER_UPDATE_STATE_UPDATED,
        state: { status: SERVER_UPDATE_STATUSES.IDLE },
      },
    ]);
    router.dispose();
    assert.strictEqual(service.listener, undefined);
  });

  test("a host without the service answers nothing and starts nothing", async () => {
    const replies: unknown[] = [];
    const router = makeRouter(undefined, replies);
    await router.route({
      type: MESSAGE_TYPES.START_SERVER_UPDATE,
      operation: SERVER_UPDATE_OPERATIONS.UPDATE,
      whenIdle: false,
    });
    await router.route(
      { type: MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS, requestId: "ask" },
      { postMessage: (message) => replies.push(message) }
    );
    assert.deepStrictEqual(replies, []);
    router.dispose();
  });
});
