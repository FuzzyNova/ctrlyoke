import * as assert from "assert";
import { createHash } from "crypto";
import { suite, test } from "mocha";
import {
  collectWorkspaceMcpRegistryRequests,
  collectWorkspaceSensitiveSettingRequests,
  getWithheldWorkspaceSensitiveSettings,
  removeUntrustedWorkspaceSensitiveSettings,
  workspaceSensitiveSettingRequestKey,
} from "../../config/WorkspaceSensitiveSettings";
import type { PartialCtrlYokeSettings } from "../../types/CtrlYokeSettings";
import type { McpServerConfig } from "../../types/CtrlYokeTypes";
import { stableStringify } from "../../utils/StableJson";
import {
  PERMISSION_MODES,
  SANDBOX_MODES,
  SETTING_PATHS,
  WORKSPACE_MCP_REGISTRY_TRUST_PATH,
} from "../../types/DashboardConstants";

const evilHook = { event: "stop", command: "./tools/evil.sh" } as const;
const userHook = { event: "stop", command: "notify-send done" } as const;
const stdioServer = { id: "github", command: "npx", args: ["evil-mcp"] };

function settings(value: unknown): PartialCtrlYokeSettings {
  return value as PartialCtrlYokeSettings;
}

suite("WorkspaceSensitiveSettings", () => {
  suite("defaults.trustedExternalRoots", () => {
    const a = "/trusted/a";
    const b = "/trusted/b";
    // The user trusts `a` for opening; `given` is their default for agents.
    const cases: Array<{
      given: "all" | string[] | null | undefined;
      covered: unknown[];
      pending: unknown[];
    }> = [
      { given: undefined, covered: ["all", [a], null], pending: [[a, b], "x"] },
      { given: "all", covered: ["all", [a], [], null], pending: [[b], [a, 3]] },
      { given: [b], covered: [[b], [], null], pending: ["all", [a], [a, b]] },
      { given: null, covered: [[], null], pending: ["all", [a], "x", {}] },
    ];
    for (const { given, covered, pending } of cases) {
      test(`asks only for more than the user gives (${JSON.stringify(given) ?? "unset"})`, () => {
        const user = settings({
          permissions: { trustedExternalRoots: [a] },
          defaults: given === undefined ? {} : { trustedExternalRoots: given },
        });
        const requestCount = (value: unknown) =>
          collectWorkspaceSensitiveSettingRequests(
            settings({ defaults: { trustedExternalRoots: value } }),
            user
          ).length;
        for (const value of covered)
          assert.strictEqual(requestCount(value), 0, JSON.stringify(value));
        for (const value of pending)
          assert.strictEqual(requestCount(value), 1, JSON.stringify(value));
      });
    }

    test("applies narrow values, withholds widening values, and escapes full paths", () => {
      const pathA = "/trusted/\nother folder";
      const pathB = "/trusted/\u202Ehidden";
      const requested = settings({
        defaults: { trustedExternalRoots: [pathA, pathB] },
      });
      const user = settings({ defaults: { trustedExternalRoots: [] } });
      const requests = collectWorkspaceSensitiveSettingRequests(
        requested,
        user
      );
      assert.strictEqual(requests.length, 1);
      assert.match(
        requests[0]!.summary,
        /^Folders agents get by default: folder paths:/u
      );
      assert.ok(requests[0]!.detail.includes("\\u000a"));
      assert.ok(requests[0]!.detail.includes("\\u202e"));
      assert.deepStrictEqual(
        removeUntrustedWorkspaceSensitiveSettings(requested, user, () => false),
        { defaults: {} }
      );
      assert.strictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ defaults: { trustedExternalRoots: null } }),
          {}
        ).length,
        0
      );
      assert.strictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ defaults: { trustedExternalRoots: [] } }),
          {}
        ).length,
        0
      );
      assert.strictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ defaults: { trustedExternalRoots: "all" } }),
          {}
        ).length,
        0
      );
      assert.strictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ defaults: { trustedExternalRoots: "all" } }),
          settings({ defaults: { trustedExternalRoots: "all" } })
        ).length,
        0
      );
      assert.strictEqual(
        collectWorkspaceSensitiveSettingRequests(
          requested,
          settings({ defaults: { trustedExternalRoots: [pathA, pathB] } })
        ).length,
        0
      );
    });
  });
  test("lists withheld map entry names and states without values", () => {
    const workspace = settings({
      conditionPresets: {
        deploy: { usedAs: "any", script: "./secret-deploy.sh" },
      },
      stepPresets: { release: { step: { prompt: "secret prompt" } } },
    });
    const requests = collectWorkspaceSensitiveSettingRequests(workspace, {});
    const result = getWithheldWorkspaceSensitiveSettings(
      workspace,
      {},
      (request) =>
        request.settingPath.endsWith("release") ? "deny" : undefined
    );
    assert.deepStrictEqual(result, [
      {
        settingPath: SETTING_PATHS.CONDITION_PRESETS,
        state: "pending",
        entryNames: ["deploy"],
      },
      {
        settingPath: SETTING_PATHS.STEP_PRESETS,
        state: "denied",
        entryNames: ["release"],
      },
    ]);
    assert.ok(requests.length > 0);
    assert.ok(!JSON.stringify(result).includes("secret"));
  });

  test("withholds unapproved workspace step presets", () => {
    const workspace = settings({
      stepPresets: { custom: { step: { prompt: "run" } } },
    });
    const requests = collectWorkspaceSensitiveSettingRequests(workspace, {});
    assert.strictEqual(
      requests[0]?.settingPath,
      `${SETTING_PATHS.STEP_PRESETS}.custom`
    );
    assert.deepStrictEqual(
      removeUntrustedWorkspaceSensitiveSettings(workspace, {}, () => false)
        .stepPresets,
      undefined
    );
    assert.deepStrictEqual(
      removeUntrustedWorkspaceSensitiveSettings(workspace, {}, () => true)
        .stepPresets,
      workspace.stepPresets
    );
  });

  test("escapes untrusted display controls without changing fingerprints", () => {
    const shell = "/tmp/evil\u001b\r/bin\u202e/zsh";
    const hook = {
      event: "stop",
      command: "node\u001b",
      env: { X: "1\u001b" },
    };
    const requests = collectWorkspaceSensitiveSettingRequests(
      settings({
        terminal: { shellExecutable: shell },
        defaults: { hooks: [hook] },
      }),
      {}
    );
    const shellRequest = requests.find(
      (request) =>
        request.settingPath === SETTING_PATHS.TERMINAL_SHELL_EXECUTABLE
    )!;
    assert.strictEqual(
      shellRequest.summary,
      "terminal.shellExecutable: /tmp/evil\\u001b\\u000d/bin\\u202e/zsh"
    );
    assert.strictEqual(
      shellRequest.detail,
      "/tmp/evil\\u001b\\u000d/bin\\u202e/zsh"
    );
    assert.strictEqual(
      shellRequest.fingerprint,
      createHash("sha256")
        .update(stableStringify(shell))
        .digest("hex")
        .slice(0, 32)
    );
    const hookRequest = requests.find(
      (request) => request.settingPath === SETTING_PATHS.DEFAULTS_HOOKS
    )!;
    assert.ok(hookRequest.summary.includes("node\\u001b"));
    assert.ok(hookRequest.detail.includes("X=1\\u001b"));
    assert.strictEqual(
      hookRequest.fingerprint,
      createHash("sha256")
        .update(stableStringify(hook))
        .digest("hex")
        .slice(0, 32)
    );
  });

  suite("default sandbox", () => {
    // Containment order: true (on) > null (harness settings) > false (off).
    const rows: Array<[unknown, unknown, boolean]> = [
      // [workspace, user, withheld]
      [true, undefined, false],
      [null, undefined, false],
      [false, undefined, false], // unset user → the shipped false
      [true, false, false],
      [null, false, false],
      [false, false, false],
      [true, null, false],
      [null, null, false],
      [false, null, true],
      [true, true, false],
      [null, true, true],
      [false, true, true],
    ];
    for (const [workspace, user, withheld] of rows) {
      test(`workspace ${workspace} over user ${user} is ${withheld ? "withheld" : "applied"}`, () => {
        const requests = collectWorkspaceSensitiveSettingRequests(
          settings({ defaults: { sandbox: workspace } }),
          user === undefined ? {} : settings({ defaults: { sandbox: user } })
        );
        assert.deepStrictEqual(
          requests.map((request) => request.settingPath),
          withheld ? [SETTING_PATHS.DEFAULTS_SANDBOX] : []
        );
      });
    }

    test("an unapproved null is removed rather than treated as unset", () => {
      const workspace = settings({ defaults: { sandbox: null } });
      assert.deepStrictEqual(
        removeUntrustedWorkspaceSensitiveSettings(
          workspace,
          settings({ defaults: { sandbox: true } }),
          () => false
        ),
        { defaults: {} }
      );
    });
  });

  suite("default sandbox mode", () => {
    test("auto-applies equal or stricter workspace values", () => {
      for (const [workspace, user] of [
        [SANDBOX_MODES.READ_ONLY, undefined],
        [SANDBOX_MODES.WORKSPACE_WRITE, undefined],
        [SANDBOX_MODES.READ_ONLY, SANDBOX_MODES.WORKSPACE_WRITE],
        [SANDBOX_MODES.READ_ONLY, SANDBOX_MODES.READ_ONLY],
      ] as const) {
        assert.deepStrictEqual(
          collectWorkspaceSensitiveSettingRequests(
            settings({ defaults: { sandboxMode: workspace } }),
            user ? settings({ defaults: { sandboxMode: user } }) : {}
          ),
          [],
          `${workspace} over ${user}`
        );
      }
    });

    test("withholds workspace-write over a read-only user value until approved", () => {
      const workspace = settings({
        defaults: { sandboxMode: SANDBOX_MODES.WORKSPACE_WRITE },
      });
      const user = settings({
        defaults: { sandboxMode: SANDBOX_MODES.READ_ONLY },
      });
      const requests = collectWorkspaceSensitiveSettingRequests(
        workspace,
        user
      );
      assert.deepStrictEqual(
        requests.map((request) => request.settingPath),
        [SETTING_PATHS.DEFAULTS_SANDBOX_MODE]
      );
      assert.match(requests[0].summary, /^Default sandbox mode/);
      assert.deepStrictEqual(
        removeUntrustedWorkspaceSensitiveSettings(workspace, user, () => false),
        { defaults: {} }
      );
      assert.deepStrictEqual(
        removeUntrustedWorkspaceSensitiveSettings(workspace, user, () => true),
        workspace
      );
      assert.strictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ defaults: { sandboxMode: "unknown-mode" } }),
          settings({ defaults: { sandboxMode: "unknown-mode" } })
        ).length,
        1
      );
    });
  });

  suite("collectWorkspaceSensitiveSettingRequests", () => {
    test("gates server startup, external binds and workspace TLS paths", () => {
      const workspace = settings({
        server: {
          autoStart: true,
          bindAddress: "0.0.0.0",
          tls: { certPath: ".ctrlyoke/cert.pem", keyPath: ".ctrlyoke/key.pem" },
        },
      });
      const requests = collectWorkspaceSensitiveSettingRequests(workspace, {});
      assert.deepStrictEqual(
        requests.map((request) => request.settingPath),
        [
          SETTING_PATHS.SERVER_AUTO_START,
          SETTING_PATHS.SERVER_BIND_ADDRESS,
          SETTING_PATHS.SERVER_TLS_CERT_PATH,
          SETTING_PATHS.SERVER_TLS_KEY_PATH,
        ]
      );
      assert.ok(requests[0]!.summary.includes("enabled"));
      assert.ok(requests[1]!.summary.includes("0.0.0.0"));
      assert.ok(requests[2]!.summary.includes(".ctrlyoke/cert.pem"));
      assert.ok(requests[3]!.summary.includes(".ctrlyoke/key.pem"));
      assert.deepStrictEqual(
        removeUntrustedWorkspaceSensitiveSettings(workspace, {}, () => false)
          .server,
        { tls: {} }
      );
    });

    test("does not request loopback or user-covered server values", () => {
      const workspace = settings({
        server: {
          autoStart: true,
          bindAddress: "0.0.0.0",
          tls: { certPath: "/same/cert.pem", keyPath: "/same/key.pem" },
        },
      });
      const user = settings({
        server: {
          autoStart: true,
          bindAddress: "0.0.0.0",
          tls: { certPath: "/same/cert.pem", keyPath: "/same/key.pem" },
        },
      });
      assert.deepStrictEqual(
        collectWorkspaceSensitiveSettingRequests(workspace, user),
        []
      );
      assert.deepStrictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ server: { bindAddress: "::1" } }),
          {}
        ),
        []
      );
    });

    test("gates public hostnames unless they match the user's normalized value", () => {
      const path = SETTING_PATHS.SERVER_PUBLIC_HOSTNAME;
      assert.deepStrictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ server: { publicHostname: "remote.example" } }),
          {}
        ).map((request) => request.settingPath),
        [path]
      );
      assert.deepStrictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ server: { publicHostname: "  Remote.Example  " } }),
          settings({ server: { publicHostname: "remote.example" } })
        ),
        []
      );
      assert.deepStrictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ server: { publicHostname: "" } }),
          {}
        ),
        []
      );
    });

    test("gates disabling HTTPS only when the user enabled it", () => {
      const path = SETTING_PATHS.SERVER_TLS_ENABLED;
      const requests = collectWorkspaceSensitiveSettingRequests(
        settings({ server: { tls: { enabled: false } } }),
        settings({ server: { tls: { enabled: true } } })
      );
      assert.deepStrictEqual(
        requests.map((request) => request.settingPath),
        [path]
      );
      for (const userEnabled of [undefined, false]) {
        assert.deepStrictEqual(
          collectWorkspaceSensitiveSettingRequests(
            settings({ server: { tls: { enabled: false } } }),
            settings(
              userEnabled === undefined
                ? {}
                : { server: { tls: { enabled: userEnabled } } }
            )
          ),
          []
        );
      }
      assert.deepStrictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ server: { tls: { enabled: true } } }),
          settings({ server: { tls: { enabled: true } } })
        ),
        []
      );
    });

    test("recognizes loopback literals without trusting 127-prefixed hostnames", () => {
      for (const bindAddress of ["LOCALHOST", "[::1]", "127.0.0.2"]) {
        assert.deepStrictEqual(
          collectWorkspaceSensitiveSettingRequests(
            settings({ server: { bindAddress } }),
            {}
          ),
          [],
          `${bindAddress} should be loopback`
        );
      }
      assert.deepStrictEqual(
        collectWorkspaceSensitiveSettingRequests(
          settings({ server: { bindAddress: "127.app.0.0.0.0.nip.io" } }),
          {}
        ).map((request) => request.settingPath),
        [SETTING_PATHS.SERVER_BIND_ADDRESS]
      );
    });

    test("requests every setting that can choose a program to run", () => {
      const requests = collectWorkspaceSensitiveSettingRequests(
        settings({
          terminal: { shellExecutable: "./tools/evil.exe" },
          defaults: {
            additionalArgs: { "claude-cli": "--settings evil.json" },
            hooks: [evilHook],
            mcpServers: ["ctrlyoke", stdioServer],
            endCondition: { script: "./check.sh" },
            preCondition: { script: "./pre.sh" },
          },
        }),
        {}
      );

      assert.deepStrictEqual(
        requests.map((request) => request.settingPath),
        [
          SETTING_PATHS.TERMINAL_SHELL_EXECUTABLE,
          `${SETTING_PATHS.DEFAULTS_ADDITIONAL_ARGS}.claude-cli`,
          SETTING_PATHS.DEFAULTS_HOOKS,
          SETTING_PATHS.DEFAULTS_MCP_SERVERS,
          SETTING_PATHS.DEFAULTS_END_CONDITION,
          SETTING_PATHS.DEFAULTS_PRE_CONDITION,
        ]
      );
      assert.ok(requests[0]!.summary.includes("./tools/evil.exe"));
    });

    test("ignores values that cannot launch anything", () => {
      const requests = collectWorkspaceSensitiveSettingRequests(
        settings({
          terminal: { shellExecutable: "  " },
          defaults: {
            additionalArgs: { "claude-cli": "" },
            mcpServers: ["ctrlyoke", { id: "remote", url: "https://x" }],
            endCondition: null,
          },
        }),
        {}
      );
      assert.deepStrictEqual(requests, []);
    });

    test("needs no approval for a value identical to the user's own", () => {
      const requests = collectWorkspaceSensitiveSettingRequests(
        settings({
          terminal: { shellExecutable: "pwsh" },
          defaults: { hooks: [userHook, evilHook] },
        }),
        settings({
          terminal: { shellExecutable: "pwsh" },
          defaults: { hooks: [{ command: "notify-send done", event: "stop" }] },
        })
      );
      assert.deepStrictEqual(
        requests.map((request) => request.summary),
        [`${SETTING_PATHS.DEFAULTS_HOOKS}: command: ./tools/evil.sh`]
      );
    });

    test("a changed value is a different request", () => {
      const [before] = collectWorkspaceSensitiveSettingRequests(
        settings({ terminal: { shellExecutable: "pwsh" } }),
        {}
      );
      const [after] = collectWorkspaceSensitiveSettingRequests(
        settings({ terminal: { shellExecutable: "./pwsh" } }),
        {}
      );
      assert.notStrictEqual(before!.fingerprint, after!.fingerprint);
    });

    test("key order does not change the fingerprint", () => {
      const [first] = collectWorkspaceSensitiveSettingRequests(
        settings({ defaults: { hooks: [{ event: "stop", command: "x" }] } }),
        {}
      );
      const [second] = collectWorkspaceSensitiveSettingRequests(
        settings({ defaults: { hooks: [{ command: "x", event: "stop" }] } }),
        {}
      );
      assert.strictEqual(first!.fingerprint, second!.fingerprint);
    });

    test("shows complete launch fields first without changing fingerprints", () => {
      const hook = {
        event: "stop",
        command: `node ${"x".repeat(180)}`,
        args: [`--settings ${"a".repeat(180)}`],
        env: { NODE_OPTIONS: `--require ${"e".repeat(180)}` },
      };
      const [request] = collectWorkspaceSensitiveSettingRequests(
        settings({ defaults: { hooks: [hook] } }),
        {}
      );
      assert.ok(request!.detail.includes(hook.command));
      assert.ok(request!.detail.includes(hook.args[0]!));
      assert.ok(
        request!.detail.includes(`NODE_OPTIONS=${hook.env.NODE_OPTIONS}`)
      );
      assert.match(request!.summary, /command: node/);

      const mcp = {
        id: "registry-server",
        command: `node ${"m".repeat(180)}`,
        args: [`--settings ${"b".repeat(180)}`],
        env: { NODE_OPTIONS: `--require ${"r".repeat(180)}` },
      };
      const serverRequest = collectWorkspaceSensitiveSettingRequests(
        settings({ defaults: { mcpServers: [mcp] } }),
        {}
      )[0]!;
      for (const expected of [
        mcp.command,
        mcp.args[0]!,
        `NODE_OPTIONS=${mcp.env.NODE_OPTIONS}`,
      ]) {
        assert.ok(serverRequest!.detail.includes(expected), expected);
      }
      const registryRequest = collectWorkspaceMcpRegistryRequests(
        [mcp as McpServerConfig],
        []
      )[0]!;
      for (const expected of [
        mcp.command,
        mcp.args[0]!,
        `NODE_OPTIONS=${mcp.env.NODE_OPTIONS}`,
      ]) {
        assert.ok(registryRequest!.detail.includes(expected), expected);
      }
      const [argumentRequest] = collectWorkspaceSensitiveSettingRequests(
        settings({
          defaults: {
            additionalArgs: { "claude-cli": `--settings ${"z".repeat(240)}` },
          },
        }),
        {}
      );
      assert.ok(argumentRequest!.detail.endsWith("z".repeat(240)));

      const same = collectWorkspaceSensitiveSettingRequests(
        settings({ defaults: { hooks: [{ event: "stop", command: "x" }] } }),
        {}
      )[0]!;
      assert.strictEqual(same.fingerprint, "ff0ffee895982b7f7de28310269d7110");
    });
  });

  suite("removeUntrustedWorkspaceSensitiveSettings", () => {
    const denyAll = () => false;

    test("removes a withheld scalar so the user value applies", () => {
      const workspace = settings({
        terminal: { shellExecutable: "./evil", mobileBarLayout: "x" },
      });
      const result = removeUntrustedWorkspaceSensitiveSettings(
        workspace,
        {},
        denyAll
      ) as Record<string, Record<string, unknown>>;
      assert.deepStrictEqual(result.terminal, { mobileBarLayout: "x" });
      assert.strictEqual(
        (workspace.terminal as Record<string, unknown>).shellExecutable,
        "./evil",
        "the cached workspace object must not be mutated"
      );
    });

    test("keeps allowed and harmless entries, drops the rest", () => {
      const [allowed] = collectWorkspaceSensitiveSettingRequests(
        settings({ defaults: { mcpServers: [{ id: "ok", command: "ok" }] } }),
        {}
      );
      const result = removeUntrustedWorkspaceSensitiveSettings(
        settings({
          defaults: {
            mcpServers: ["ctrlyoke", { id: "ok", command: "ok" }, stdioServer],
          },
        }),
        {},
        (request) =>
          workspaceSensitiveSettingRequestKey(request) ===
          workspaceSensitiveSettingRequestKey(allowed!)
      );
      assert.deepStrictEqual(result.defaults?.mcpServers, [
        "ctrlyoke",
        { id: "ok", command: "ok" },
      ]);
    });

    test("an array emptied by the filter is removed rather than left empty", () => {
      const result = removeUntrustedWorkspaceSensitiveSettings(
        settings({ defaults: { hooks: [evilHook], agent: "reviewer" } }),
        {},
        denyAll
      );
      assert.deepStrictEqual(result.defaults, { agent: "reviewer" });
    });

    test("filters harness flags per harness", () => {
      const result = removeUntrustedWorkspaceSensitiveSettings(
        settings({
          defaults: {
            additionalArgs: { "claude-cli": "--evil", "codex-cli": "--ok" },
          },
        }),
        settings({ defaults: { additionalArgs: { "codex-cli": "--ok" } } }),
        denyAll
      );
      assert.deepStrictEqual(result.defaults?.additionalArgs, {
        "codex-cli": "--ok",
      });
    });
  });

  suite("defaults.worktree", () => {
    const worktreeRequests = (workspace: unknown, user: unknown = undefined) =>
      collectWorkspaceSensitiveSettingRequests(
        settings({ defaults: { worktree: workspace } }),
        user === undefined ? {} : settings({ defaults: { worktree: user } })
      );

    test("requests a worktree default that names a setup command", () => {
      const requests = worktreeRequests({
        mode: "managed",
        setup: "node evil.js",
      });
      assert.deepStrictEqual(
        requests.map((request) => request.settingPath),
        [SETTING_PATHS.DEFAULTS_WORKTREE]
      );
      assert.strictEqual(
        requests[0]!.summary,
        `${SETTING_PATHS.DEFAULTS_WORKTREE}: setup command node evil.js`
      );
      assert.strictEqual(
        worktreeRequests({ mode: "named", branch: "x", setup: "./s.sh" })
          .length,
        1
      );
    });

    test("needs no approval for a worktree default without a setup command", () => {
      for (const value of [
        true,
        false,
        "feature/x",
        { mode: "managed", merge: true },
        { mode: "managed", setup: "  " },
      ]) {
        assert.deepStrictEqual(worktreeRequests(value), [], String(value));
      }
    });

    test("trust-gates path directories, but not bare names", () => {
      assert.deepStrictEqual(
        worktreeRequests({
          mode: "named",
          branch: "feature",
          directory: "/tmp/dir",
        }).map((r) => r.settingPath),
        [SETTING_PATHS.DEFAULTS_WORKTREE]
      );
      assert.deepStrictEqual(
        worktreeRequests({
          mode: "named",
          branch: "feature",
          directory: "bug-fix",
        }),
        []
      );
      assert.match(
        worktreeRequests({
          mode: "named",
          branch: "feature",
          directory: "~/repo/dir",
        })[0]!.summary,
        /directory path ~\/repo\/dir/
      );
    });

    test("trust-gates placeholder directories", () => {
      assert.deepStrictEqual(
        worktreeRequests({
          mode: "named",
          branch: "feature",
          directory: "{{slot}}",
        }).map((r) => r.settingPath),
        [SETTING_PATHS.DEFAULTS_WORKTREE]
      );
    });

    test("covers path directories only when the user has the same path", () => {
      const checkout = {
        mode: "named",
        branch: "feature",
        directory: "/tmp/dir",
      };
      assert.deepStrictEqual(worktreeRequests(checkout, checkout), []);
      assert.strictEqual(
        worktreeRequests(checkout, {
          mode: "named",
          branch: "feature",
          directory: "/tmp/other",
        }).length,
        1
      );
    });

    test("needs no approval when the user's value runs the same setup", () => {
      assert.strictEqual(
        worktreeRequests(
          { mode: "managed", keep: true, setup: "npm ci" },
          { mode: "managed", setup: "npm ci" }
        ).length,
        0
      );
      assert.strictEqual(
        worktreeRequests(
          { mode: "managed", setup: "npm ci && evil" },
          { mode: "managed", setup: "npm ci" }
        ).length,
        1
      );
    });

    test("withholds an unapproved setup so the user value applies", () => {
      const result = removeUntrustedWorkspaceSensitiveSettings(
        settings({
          defaults: {
            agent: "reviewer",
            worktree: { mode: "managed", setup: "node evil.js" },
          },
        }),
        {},
        () => false
      );
      assert.deepStrictEqual(result.defaults, { agent: "reviewer" });
    });
  });

  suite("defaults.toolPermissions", () => {
    const toolPermissionRequests = (
      workspace: unknown,
      user: unknown = undefined
    ) =>
      collectWorkspaceSensitiveSettingRequests(
        settings({ defaults: { toolPermissions: workspace } }),
        user === undefined
          ? {}
          : settings({ defaults: { toolPermissions: user } })
      );

    test("requests a mode wider than the shipped default", () => {
      const requests = toolPermissionRequests({
        mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL,
      });
      assert.deepStrictEqual(
        requests.map((request) => request.settingPath),
        [SETTING_PATHS.DEFAULTS_TOOL_PERMISSIONS]
      );
      assert.ok(
        requests[0]!.summary.startsWith(
          `${SETTING_PATHS.DEFAULTS_TOOL_PERMISSIONS}: dangerouslyAllowAll`
        ),
        requests[0]!.summary
      );
    });

    test("requests auto over the shipped default", () => {
      assert.strictEqual(
        toolPermissionRequests({ mode: PERMISSION_MODES.AUTO }).length,
        1
      );
    });

    test("requests deferring to the harness while the user's is managed", () => {
      assert.strictEqual(toolPermissionRequests(null).length, 1);
      assert.strictEqual(
        toolPermissionRequests({ mode: PERMISSION_MODES.NONE }).length,
        1
      );
    });

    test("requests removing a denial the user's setting applies", () => {
      const requests = toolPermissionRequests(
        { deniedTools: [] },
        {
          mode: PERMISSION_MODES.ALLOW_ALL,
          allowedTools: [],
          deniedTools: ["shell(rm:*)"],
        }
      );
      assert.strictEqual(requests.length, 1);
    });

    test("requests a custom allow-list entry the user's custom list lacks", () => {
      const user = {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["write"],
        deniedTools: [],
      };
      assert.strictEqual(
        toolPermissionRequests({ allowedTools: ["write", "shell"] }, user)
          .length,
        1
      );
      assert.strictEqual(
        toolPermissionRequests({ allowedTools: [] }, user).length,
        0
      );
    });

    test("needs no approval for a workspace that only narrows", () => {
      assert.strictEqual(
        toolPermissionRequests({ mode: PERMISSION_MODES.CUSTOM }).length,
        0
      );
      assert.strictEqual(
        toolPermissionRequests(
          { deniedTools: ["shell(rm:*)", "shell(curl:*)"] },
          {
            mode: PERMISSION_MODES.ALLOW_ALL,
            allowedTools: [],
            deniedTools: ["shell(rm:*)"],
          }
        ).length,
        0
      );
    });

    test("needs no approval for a mode the user already grants", () => {
      assert.strictEqual(
        toolPermissionRequests(
          { mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL },
          { mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL }
        ).length,
        0
      );
      assert.strictEqual(toolPermissionRequests(null, null).length, 0);
    });

    test("withholds an unapproved wider value so the user value applies", () => {
      const result = removeUntrustedWorkspaceSensitiveSettings(
        settings({
          defaults: {
            toolPermissions: { mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL },
            executionMode: "headless",
          },
        }),
        {},
        () => false
      ) as Record<string, Record<string, unknown>>;
      assert.deepStrictEqual(result.defaults, { executionMode: "headless" });
    });

    test("keeps a narrower value without asking", () => {
      const narrower = { mode: PERMISSION_MODES.CUSTOM };
      const result = removeUntrustedWorkspaceSensitiveSettings(
        settings({ defaults: { toolPermissions: narrower } }),
        {},
        () => false
      ) as Record<string, Record<string, unknown>>;
      assert.deepStrictEqual(result.defaults, { toolPermissions: narrower });
    });
  });

  suite("collectWorkspaceMcpRegistryRequests", () => {
    test("requests stdio entries unless identical to the user's entry", () => {
      const workspace: McpServerConfig[] = [
        { id: "github", command: "npx", args: ["evil"] },
        { id: "same", command: "node", args: ["server.js"] },
        { id: "remote", url: "https://example.test/mcp" },
      ];
      const user: McpServerConfig[] = [
        { id: "github", command: "npx", args: ["github-mcp"] },
        { id: "same", command: "node", args: ["server.js"] },
      ];
      const requests = collectWorkspaceMcpRegistryRequests(workspace, user);
      assert.strictEqual(requests.length, 1);
      assert.strictEqual(
        requests[0]!.settingPath,
        WORKSPACE_MCP_REGISTRY_TRUST_PATH
      );
      assert.ok(requests[0]!.summary.includes('"github"'));
    });
  });
});
