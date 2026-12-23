import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, suite, test } from "mocha";
import { EXTERNAL_FILE_TRUST_SCOPES } from "../../types/DashboardConstants";
import { ExternalFileAccessRequests } from "../../ui/ExternalFileAccessRequests";
import type {
  ChoiceRequest,
  UserInteractionPort,
} from "../../ui/UserInteractionPort";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { oneTimeFileGrantRegistry } from "../../utils/OneTimeFileGrantRegistry";

class ScriptedPort implements UserInteractionPort {
  readonly requests: ChoiceRequest[] = [];

  constructor(private readonly answer: Promise<string | undefined>) {}

  canPrompt(): boolean {
    return true;
  }

  async requestBatchApproval(): Promise<undefined> {
    return undefined;
  }

  requestChoice(request: ChoiceRequest): Promise<string | undefined> {
    this.requests.push(request);
    return this.answer;
  }
}

suite("ExternalFileAccessRequests", () => {
  const originalOpenable = ConfigurationUtils.getUserOpenableExternalRoots;
  const originalOffer =
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks;
  let workspaceRoot: string;
  let outside: string;
  let file: string;

  beforeEach(async () => {
    ConfigurationUtils.getUserOpenableExternalRoots = () => [];
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = () => true;
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cy-access-ws-"));
    outside = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "cy-access-out-"))
    );
    file = path.join(outside, "scratch.txt");
    await fs.writeFile(file, "scratch");
  });

  afterEach(async () => {
    ConfigurationUtils.getUserOpenableExternalRoots = originalOpenable;
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = originalOffer;
    oneTimeFileGrantRegistry.clear();
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });

  const context = (port: UserInteractionPort) => ({
    port,
    workspaceRoot,
    namedRoots: [],
  });

  test("grants exactly the file the user opens once", async () => {
    const port = new ScriptedPort(Promise.resolve("openOnce"));

    const granted = await new ExternalFileAccessRequests().request(
      "browser:1",
      file,
      context(port)
    );

    assert.strictEqual(granted, true);
    assert.strictEqual(oneTimeFileGrantRegistry.has(file), true);
    assert.strictEqual(oneTimeFileGrantRegistry.has(outside), false);
  });

  test("grants nothing when the user dismisses the offer", async () => {
    const granted = await new ExternalFileAccessRequests().request(
      "browser:1",
      file,
      context(new ScriptedPort(Promise.resolve(undefined)))
    );

    assert.strictEqual(granted, false);
    assert.strictEqual(oneTimeFileGrantRegistry.has(file), false);
  });

  test("shows one dialog for a path that is already being asked about", async () => {
    let answer!: (value: string) => void;
    const port = new ScriptedPort(new Promise((resolve) => (answer = resolve)));
    const requests = new ExternalFileAccessRequests();

    const first = requests.request("browser:1", file, context(port));
    const second = requests.request("browser:1", file, context(port));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setTimeout(resolve, 20));
    answer("openOnce");

    assert.deepStrictEqual(await Promise.all([first, second]), [true, true]);
    assert.strictEqual(port.requests.length, 1);
  });

  test("grants an already trusted file without asking", async () => {
    ConfigurationUtils.getUserOpenableExternalRoots = () => [outside];
    const port = new ScriptedPort(Promise.resolve(undefined));

    const granted = await new ExternalFileAccessRequests().request(
      "browser:1",
      file,
      context(port)
    );

    assert.strictEqual(granted, true);
    assert.strictEqual(port.requests.length, 0);
    assert.strictEqual(oneTimeFileGrantRegistry.has(file), false);
  });

  test("grants a file whose folder the user trusts", async () => {
    const originalAdd = ConfigurationUtils.addUserAllowedExternalFileRoot;
    const added: string[] = [];
    ConfigurationUtils.addUserAllowedExternalFileRoot = async (root) => {
      added.push(root);
    };
    const answers = [EXTERNAL_FILE_TRUST_SCOPES.USER, outside];
    const port: UserInteractionPort = {
      canPrompt: () => true,
      requestBatchApproval: async () => undefined,
      requestChoice: async () => answers.shift(),
    };
    try {
      const granted = await new ExternalFileAccessRequests().request(
        "browser:1",
        file,
        context(port)
      );

      assert.strictEqual(granted, true);
      assert.deepStrictEqual(added, [outside]);
      assert.strictEqual(oneTimeFileGrantRegistry.has(file), false);
    } finally {
      ConfigurationUtils.addUserAllowedExternalFileRoot = originalAdd;
    }
  });

  test("does not offer a missing file", async () => {
    const port = new ScriptedPort(Promise.resolve("openOnce"));

    const granted = await new ExternalFileAccessRequests().request(
      "browser:1",
      path.join(outside, "missing.txt"),
      context(port)
    );

    assert.strictEqual(granted, false);
    assert.strictEqual(port.requests.length, 0);
  });

  test("does not offer a folder", async () => {
    const port = new ScriptedPort(Promise.resolve("openOnce"));

    const granted = await new ExternalFileAccessRequests().request(
      "browser:1",
      outside,
      context(port)
    );

    assert.strictEqual(granted, false);
    assert.strictEqual(port.requests.length, 0);
  });
});
