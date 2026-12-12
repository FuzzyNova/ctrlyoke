import * as assert from "assert";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { suite, setup, teardown, test } from "mocha";
import { WebSocket } from "ws";
import {
  HostedLicenseGateEndpoint,
  type HostedLicenseGateService,
} from "../../server/HostedLicenseGateEndpoint";
import {
  LICENSE_TIERS,
  type Entitlement,
  type LicenseMachineSummary,
  type LicenseSeatUsage,
} from "../../license/LicenseService";
import {
  HOSTED_LICENSE_GATE,
  LICENSE_UI,
  MESSAGE_TYPES,
} from "../../types/DashboardConstants";
import { TypedEmitter } from "../../utils/TypedEmitter";

const FREE: Entitlement = {
  tier: LICENSE_TIERS.FREE,
  features: new Set(),
  expiresAt: null,
};
const PRO: Entitlement = {
  tier: LICENSE_TIERS.PRO,
  features: new Set(),
  expiresAt: null,
};

/** A license service whose trial has ended, recording every call. */
class FakeGateLicenseService implements HostedLicenseGateService {
  readonly calls: string[] = [];
  entitlement = FREE;
  private readonly changes = new TypedEmitter<Entitlement>();
  readonly onDidChangeEntitlement = this.changes.event;

  becomePro(): void {
    this.entitlement = PRO;
    this.changes.fire(PRO);
  }

  async getEntitlement(): Promise<Entitlement> {
    return this.entitlement;
  }
  async isPro(): Promise<boolean> {
    return this.entitlement.tier === LICENSE_TIERS.PRO;
  }
  async canUseRemoteAccess(): Promise<boolean> {
    return this.isPro();
  }
  async getRemoteAccessTrialEndsAt(): Promise<number | null> {
    return 1;
  }
  async getStoredLicenseKey(): Promise<string | undefined> {
    return "STORED-KEY";
  }
  async activateWithKey(key: string): Promise<Entitlement> {
    this.calls.push(`activate:${key}`);
    this.becomePro();
    return PRO;
  }
  async importLicenseFile(blob: string): Promise<Entitlement> {
    this.calls.push(`import:${blob}`);
    return PRO;
  }
  async deactivate(): Promise<void> {
    this.calls.push("deactivate");
  }
  async listMachines(): Promise<LicenseMachineSummary[]> {
    this.calls.push("listMachines");
    return [];
  }
  async getSeatUsage(): Promise<LicenseSeatUsage> {
    this.calls.push("seatUsage");
    return { used: 0, max: null };
  }
  async deactivateMachine(_key: string, machineId: string): Promise<void> {
    this.calls.push(`deactivateMachine:${machineId}`);
  }
}

interface GateClient {
  ws: WebSocket;
  messages: Array<Record<string, unknown>>;
  next(
    predicate: (message: Record<string, unknown>) => boolean
  ): Promise<Record<string, unknown>>;
}

suite("HostedLicenseGateEndpoint", () => {
  let httpServer: Server;
  let endpoint: HostedLicenseGateEndpoint;
  let service: FakeGateLicenseService;
  let now: number;
  let acceptsCredentials: boolean;
  const clients: WebSocket[] = [];

  setup(async () => {
    service = new FakeGateLicenseService();
    now = 1_000_000;
    acceptsCredentials = true;
    endpoint = new HostedLicenseGateEndpoint(service, () => now);
    httpServer = createServer();
    httpServer.on("upgrade", (req, socket, head) =>
      endpoint.handleUpgrade(req, socket, head, acceptsCredentials)
    );
    await new Promise<void>((resolve) =>
      httpServer.listen(0, "127.0.0.1", resolve)
    );
  });

  teardown(async () => {
    for (const ws of clients.splice(0)) ws.terminate();
    endpoint.dispose();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  async function connect(): Promise<GateClient> {
    const port = (httpServer.address() as AddressInfo).port;
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}${HOSTED_LICENSE_GATE.SOCKET_PATH}`
    );
    clients.push(ws);
    const messages: Array<Record<string, unknown>> = [];
    const waiters: Array<{
      predicate: (message: Record<string, unknown>) => boolean;
      resolve: (message: Record<string, unknown>) => void;
    }> = [];
    ws.on("message", (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      messages.push(message);
      for (const waiter of waiters.splice(0)) {
        if (waiter.predicate(message)) waiter.resolve(message);
        else waiters.push(waiter);
      }
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    return {
      ws,
      messages,
      next: (predicate) => {
        const seen = messages.find(predicate);
        if (seen) {
          messages.splice(messages.indexOf(seen), 1);
          return Promise.resolve(seen);
        }
        return new Promise((resolve) => {
          waiters.push({
            predicate,
            resolve: (message) => {
              messages.splice(messages.indexOf(message), 1);
              resolve(message);
            },
          });
        });
      },
    };
  }

  const ofType = (type: string) => (message: Record<string, unknown>) =>
    message.type === type;
  const resultFor = (action: string) => (message: Record<string, unknown>) =>
    message.type === MESSAGE_TYPES.LICENSE_ACTION_RESULT &&
    message.action === action;

  test("sends the license state on connect", async () => {
    acceptsCredentials = false;
    const client = await connect();
    const state = await client.next(ofType(MESSAGE_TYPES.LICENSE_GATE_STATE));
    assert.strictEqual(state.acceptsCredentials, false);
    assert.deepStrictEqual(
      {
        isPro: (state.licenseAccess as { isPro: boolean }).isPro,
        hasRemoteAccess: (state.licenseAccess as { hasRemoteAccess: boolean })
          .hasRemoteAccess,
      },
      { isPro: false, hasRemoteAccess: false }
    );
  });

  test("activating a key tells the page to load the dashboard", async () => {
    const client = await connect();
    await client.next(ofType(MESSAGE_TYPES.LICENSE_GATE_STATE));
    client.ws.send(
      JSON.stringify({
        type: MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
        key: "PRO-KEY",
      })
    );
    const result = await client.next(
      resultFor(MESSAGE_TYPES.ACTIVATE_LICENSE_KEY)
    );
    assert.strictEqual(result.status, "success");
    await client.next(ofType(MESSAGE_TYPES.LICENSE_GATE_ENTITLED));
    assert.deepStrictEqual(service.calls, ["activate:PRO-KEY"]);
  });

  test("an entitlement change elsewhere reaches an open page", async () => {
    const client = await connect();
    await client.next(ofType(MESSAGE_TYPES.LICENSE_GATE_STATE));
    service.becomePro();
    await client.next(ofType(MESSAGE_TYPES.LICENSE_GATE_ENTITLED));
  });

  test("over plain HTTP refuses a license key or file without reading it", async () => {
    acceptsCredentials = false;
    const client = await connect();
    client.ws.send(
      JSON.stringify({
        type: MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
        key: "PRO-KEY",
      })
    );
    client.ws.send(
      JSON.stringify({ type: MESSAGE_TYPES.IMPORT_LICENSE_FILE, blob: "BLOB" })
    );
    for (const action of [
      MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
      MESSAGE_TYPES.IMPORT_LICENSE_FILE,
    ]) {
      const result = await client.next(resultFor(action));
      assert.strictEqual(result.status, "error");
      assert.strictEqual(
        result.message,
        LICENSE_UI.LICENSE_GATE_HTTPS_REQUIRED
      );
    }
    // Listing machines sends no credential, so it still works.
    client.ws.send(
      JSON.stringify({ type: MESSAGE_TYPES.REQUEST_LICENSE_MACHINES })
    );
    await client.next(ofType(MESSAGE_TYPES.LICENSE_MACHINES_UPDATED));
    assert.deepStrictEqual(service.calls, ["listMachines"]);
  });

  test("refuses everything outside the activation page's functions", async () => {
    const client = await connect();
    for (const type of [
      MESSAGE_TYPES.READY,
      MESSAGE_TYPES.DEACTIVATE_LICENSE,
      MESSAGE_TYPES.REQUEST_LICENSE_SEAT_USAGE,
      MESSAGE_TYPES.EXECUTE_PROMPT,
    ]) {
      client.ws.send(JSON.stringify({ type }));
      const result = await client.next(resultFor(type));
      assert.strictEqual(result.status, "error");
      assert.strictEqual(result.message, LICENSE_UI.LICENSE_GATE_UNSUPPORTED);
    }
    assert.deepStrictEqual(service.calls, []);
  });

  test("rate-limits license requests per socket", async () => {
    const client = await connect();
    const send = () =>
      client.ws.send(
        JSON.stringify({ type: MESSAGE_TYPES.REQUEST_LICENSE_MACHINES })
      );
    for (let i = 0; i < HOSTED_LICENSE_GATE.MAX_REQUESTS_PER_WINDOW; i++) {
      send();
      const result = await client.next(
        resultFor(MESSAGE_TYPES.REQUEST_LICENSE_MACHINES)
      );
      assert.strictEqual(result.status, "success");
    }
    send();
    const limited = await client.next(
      resultFor(MESSAGE_TYPES.REQUEST_LICENSE_MACHINES)
    );
    assert.strictEqual(limited.message, LICENSE_UI.LICENSE_GATE_RATE_LIMITED);
    assert.strictEqual(
      service.calls.length,
      HOSTED_LICENSE_GATE.MAX_REQUESTS_PER_WINDOW
    );

    now += HOSTED_LICENSE_GATE.RATE_WINDOW_MS;
    send();
    const admitted = await client.next(
      resultFor(MESSAGE_TYPES.REQUEST_LICENSE_MACHINES)
    );
    assert.strictEqual(admitted.status, "success");
  });
});
