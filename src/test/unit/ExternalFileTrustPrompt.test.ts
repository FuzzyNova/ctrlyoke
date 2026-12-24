import * as assert from "assert";
import * as fsSync from "fs";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, suite, test } from "mocha";
import {
  confirmExternalFileTrust,
  type ExternalFileTrustContext,
} from "../../ui/ExternalRootsApproval";
import type {
  ChoiceRequest,
  UserInteractionPort,
} from "../../ui/UserInteractionPort";
import {
  CONFIG_KEYS,
  ConfigurationUtils,
} from "../../utils/ConfigurationUtils";
import { configService } from "../../config/CtrlYokeConfigService";
import {
  EXTERNAL_FILE_TRUST_RESULTS,
  EXTERNAL_FILE_TRUST_SCOPES,
  EXTERNAL_FILE_TRUST_WARNING_ANSWERS,
  TRUST_DECISIONS,
} from "../../types/DashboardConstants";
import type {
  ExternalRootTrustDecision,
  ExternalRootsTrustStore,
} from "../../config/ExternalRootsTrustStore";
import { useFakeUserHome } from "../helpers/fakeUserHome";
import { symlinkOrSkip } from "../helpers/symlinks";
import { removeTempDir } from "../helpers/tempWorkspace";

const { OPEN_ONCE, DENIED, TRUSTED } = EXTERNAL_FILE_TRUST_RESULTS;
const { USER, WORKSPACE } = EXTERNAL_FILE_TRUST_SCOPES;
const { CANCEL, CONFIRM } = EXTERNAL_FILE_TRUST_WARNING_ANSWERS;

/** Answers each question in turn; an exhausted script dismisses the dialog. */
class ScriptedPort implements UserInteractionPort {
  readonly requests: ChoiceRequest[] = [];
  private readonly answers: Array<string | undefined>;

  constructor(...answers: Array<string | undefined>) {
    this.answers = answers;
  }

  canPrompt(): boolean {
    return true;
  }

  async requestBatchApproval(): Promise<undefined> {
    return undefined;
  }

  async requestChoice(request: ChoiceRequest): Promise<string | undefined> {
    this.requests.push(request);
    return this.answers.shift();
  }

  values(index: number): string[] {
    return this.requests[index].choices.map((choice) => choice.value);
  }
}

class RecordingTrustStore implements Pick<
  ExternalRootsTrustStore,
  "setDecisions"
> {
  readonly decisions: Array<{
    roots: readonly string[];
    decision: ExternalRootTrustDecision;
  }> = [];

  async setDecisions(
    _scopeIdentity: string,
    roots: readonly string[],
    decision: ExternalRootTrustDecision
  ): Promise<void> {
    this.decisions.push({ roots, decision });
  }
}

suite("ExternalFileTrustPrompt", () => {
  const original = {
    offer: ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks,
    addUser: ConfigurationUtils.addUserAllowedExternalFileRoot,
    addWorkspace: ConfigurationUtils.addWorkspaceAllowedExternalFileRoot,
    shared: ConfigurationUtils.areTrustedFoldersSharedWithAgents,
  };
  let temp: string;
  let home: string;
  let folder: string;
  let file: string;
  let workspaceRoot: string;
  let restoreHome: () => void;
  let userRoots: string[];
  let workspaceRoots: string[];
  let store: RecordingTrustStore;

  beforeEach(async () => {
    temp = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "cy-trust-"))
    );
    home = path.join(temp, "people", "me");
    folder = path.join(temp, "outside", "nested");
    workspaceRoot = path.join(temp, "workspace");
    for (const dir of [home, folder, workspaceRoot])
      await fs.mkdir(dir, { recursive: true });
    file = path.join(folder, "scratch.txt");
    await fs.writeFile(file, "scratch");
    restoreHome = useFakeUserHome(home);
    userRoots = [];
    workspaceRoots = [];
    store = new RecordingTrustStore();
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = () => true;
    ConfigurationUtils.areTrustedFoldersSharedWithAgents = () => true;
    ConfigurationUtils.addUserAllowedExternalFileRoot = async (root) => {
      userRoots.push(root);
    };
    ConfigurationUtils.addWorkspaceAllowedExternalFileRoot = async (root) => {
      workspaceRoots.push(root);
    };
  });

  afterEach(async () => {
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = original.offer;
    ConfigurationUtils.addUserAllowedExternalFileRoot = original.addUser;
    ConfigurationUtils.addWorkspaceAllowedExternalFileRoot =
      original.addWorkspace;
    ConfigurationUtils.areTrustedFoldersSharedWithAgents = original.shared;
    restoreHome();
    await removeTempDir(temp);
  });

  const context = (
    port: UserInteractionPort,
    extra: Partial<ExternalFileTrustContext> = {}
  ): ExternalFileTrustContext => ({
    port,
    workspaceRoot,
    trustStore: store,
    ...extra,
  });

  const assertNothingWritten = () => {
    assert.deepStrictEqual(userRoots, []);
    assert.deepStrictEqual(workspaceRoots, []);
    assert.deepStrictEqual(store.decisions, []);
  };

  for (const { name, allowOpenOnce, withWorkspace, expected } of [
    {
      name: "Open once and a workspace",
      allowOpenOnce: true,
      withWorkspace: true,
      expected: [OPEN_ONCE, USER, WORKSPACE],
    },
    {
      name: "Open once only",
      allowOpenOnce: true,
      withWorkspace: false,
      expected: [OPEN_ONCE, USER],
    },
    {
      name: "a workspace only",
      allowOpenOnce: false,
      withWorkspace: true,
      expected: [USER, WORKSPACE],
    },
    {
      name: "neither",
      allowOpenOnce: false,
      withWorkspace: false,
      expected: [USER],
    },
  ]) {
    test(`orders the choices with ${name}`, async () => {
      const port = new ScriptedPort(undefined);
      await confirmExternalFileTrust(
        file,
        context(port, {
          allowOpenOnce,
          workspaceRoot: withWorkspace ? workspaceRoot : undefined,
        })
      );
      assert.deepStrictEqual(port.values(0), expected);
    });
  }

  for (const [label, ancestor] of [
    ["the parent", 0],
    ["an ancestor", 1],
  ] as const) {
    const chosen = () => (ancestor ? path.dirname(folder) : folder);

    test(`trusts ${label} for the user`, async () => {
      const port = new ScriptedPort(USER, chosen());
      assert.strictEqual(
        await confirmExternalFileTrust(file, context(port)),
        TRUSTED
      );
      assert.strictEqual(port.values(1)[ancestor], chosen());
      assert.deepStrictEqual(userRoots, [chosen()]);
      assert.deepStrictEqual(workspaceRoots, []);
      assert.strictEqual(port.requests.length, 2);
    });

    test(`trusts and approves ${label} for the workspace`, async () => {
      assert.strictEqual(
        await confirmExternalFileTrust(
          file,
          context(new ScriptedPort(WORKSPACE, chosen()))
        ),
        TRUSTED
      );
      assert.deepStrictEqual(workspaceRoots, [chosen()]);
      assert.deepStrictEqual(userRoots, []);
      assert.deepStrictEqual(store.decisions, [
        { roots: [chosen()], decision: TRUST_DECISIONS.ALLOW },
      ]);
    });
  }

  for (const [label, sensitive] of [
    ["the home folder", () => home],
    ["a folder above home", () => path.dirname(home)],
    ["the filesystem root", () => path.parse(home).root],
  ] as const) {
    const inHome = () => path.join(home, "note.txt");

    test(`warns before trusting ${label}`, async () => {
      const port = new ScriptedPort(USER, sensitive(), CONFIRM);
      assert.strictEqual(
        await confirmExternalFileTrust(inHome(), context(port)),
        TRUSTED
      );
      assert.deepStrictEqual(port.values(2), [CANCEL, CONFIRM]);
      assert.match(port.requests[2].detail, /open everything in/);
      assert.match(port.requests[2].detail, /dashboard will be able to edit/);
      assert.match(port.requests[2].detail, /to their agents too/);
      assert.deepStrictEqual(userRoots, [sensitive()]);
    });

    test(`writes nothing when the warning for ${label} is declined`, async () => {
      for (const answer of [CANCEL, undefined]) {
        const port = new ScriptedPort(WORKSPACE, sensitive(), answer);
        assert.strictEqual(
          await confirmExternalFileTrust(inHome(), context(port)),
          DENIED
        );
      }
      assertNothingWritten();
    });
  }

  for (const [label, levels] of [
    ["the home folder", 0],
    ["a folder above home", 1],
  ] as const) {
    test(`warns before trusting ${label} typed in another case`, async function () {
      const otherCase = path.join(temp, "PEOPLE", "ME");
      if (!fsSync.existsSync(otherCase)) this.skip();
      // The folders on offer are spelled as they are on disk.
      const sensitive = levels ? path.dirname(home) : home;
      const port = new ScriptedPort(USER, sensitive, CANCEL);

      assert.strictEqual(
        await confirmExternalFileTrust(
          path.join(otherCase, "note.txt"),
          context(port)
        ),
        DENIED
      );
      assert.strictEqual(port.requests.length, 3);
      assertNothingWritten();
    });
  }

  test("warns when home itself is a link and its target is chosen", async function () {
    const link = path.join(temp, "home-link");
    await symlinkOrSkip(this, home, link, "dir");
    restoreHome();
    restoreHome = useFakeUserHome(link);
    const port = new ScriptedPort(USER, home, CANCEL);

    await confirmExternalFileTrust(path.join(home, "note.txt"), context(port));

    assert.strictEqual(port.requests.length, 3);
    assertNothingWritten();
  });

  test("does not warn for an ordinary folder inside home", async () => {
    const inside = path.join(home, "notes");
    await fs.mkdir(inside);
    const port = new ScriptedPort(USER, inside);

    assert.strictEqual(
      await confirmExternalFileTrust(path.join(inside, "a.txt"), context(port)),
      TRUSTED
    );
    assert.strictEqual(port.requests.length, 2);
    assert.deepStrictEqual(userRoots, [inside]);
  });

  test("writes nothing when a question is dismissed", async () => {
    for (const port of [
      new ScriptedPort(undefined),
      new ScriptedPort(USER, undefined),
      new ScriptedPort(WORKSPACE, undefined),
    ]) {
      assert.strictEqual(
        await confirmExternalFileTrust(file, context(port)),
        DENIED
      );
    }
    assertNothingWritten();
  });

  test("refuses an answer that was not offered", async () => {
    const attempts: Array<[ScriptedPort, Partial<ExternalFileTrustContext>]> = [
      [new ScriptedPort("workflow", folder), {}],
      [new ScriptedPort(OPEN_ONCE), { allowOpenOnce: false }],
      [new ScriptedPort(WORKSPACE, folder), { workspaceRoot: undefined }],
      [new ScriptedPort(USER, home), {}],
      [new ScriptedPort(USER, path.parse(home).root + "nowhere"), {}],
      [new ScriptedPort(USER, path.dirname(home), "yes"), {}],
    ];
    for (const [port, extra] of attempts) {
      const target = port === attempts[5][0] ? path.join(home, "a") : file;
      assert.strictEqual(
        await confirmExternalFileTrust(target, context(port, extra)),
        DENIED
      );
    }
    assertNothingWritten();
  });

  test("offers the folders of a link's target and shows both paths", async function () {
    const linkFolder = path.join(temp, "links");
    await fs.mkdir(linkFolder);
    const link = path.join(linkFolder, "link.txt");
    await symlinkOrSkip(this, file, link);
    const port = new ScriptedPort(USER, folder);

    await confirmExternalFileTrust(link, context(port));

    assert.strictEqual(
      port.requests[0].detail,
      `Link path: ${link}\nReal path: ${file}`
    );
    assert.strictEqual(port.values(1)[0], folder);
    assert.ok(!port.values(1).includes(linkFolder));
    assert.deepStrictEqual(userRoots, [folder]);
  });

  test("starts a folder target with itself and offers no Open once", async () => {
    const port = new ScriptedPort(USER, folder);
    await confirmExternalFileTrust(
      folder,
      context(port, { allowOpenOnce: true })
    );
    assert.deepStrictEqual(port.values(0), [USER, WORKSPACE]);
    assert.strictEqual(port.values(1)[0], folder);
  });

  test("writes no setting for Open once", async () => {
    const port = new ScriptedPort(OPEN_ONCE);
    assert.strictEqual(
      await confirmExternalFileTrust(
        file,
        context(port, { allowOpenOnce: true })
      ),
      OPEN_ONCE
    );
    assert.strictEqual(port.requests.length, 1);
    assertNothingWritten();
  });

  test("asks nothing when the offer is turned off", async () => {
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = () => false;
    const port = new ScriptedPort(USER, folder);
    assert.strictEqual(
      await confirmExternalFileTrust(file, context(port)),
      DENIED
    );
    assert.strictEqual(port.requests.length, 0);
    assertNothingWritten();
  });

  for (const [value, expected] of [
    [
      "all",
      "Workflows that inherit trusted folders give it to their agents too.",
    ],
    [[], "Agents don't get this folder."],
    [null, "Agents don't get this folder."],
  ] as const) {
    test(`says what agents get when the default is ${JSON.stringify(value)}`, async () => {
      ConfigurationUtils.areTrustedFoldersSharedWithAgents = original.shared;
      const originalGet = configService.get;
      configService.get = ((key: string) =>
        key === CONFIG_KEYS.DEFAULTS
          ? { trustedExternalRoots: value }
          : originalGet.call(
              configService,
              key as never
            )) as typeof configService.get;
      try {
        const port = new ScriptedPort(USER, undefined);
        await confirmExternalFileTrust(file, context(port));
        assert.strictEqual(port.requests[1].detail, expected);
      } finally {
        configService.get = originalGet;
      }
    });
  }
});
