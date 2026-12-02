import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import {
  CLI_USAGE_JSON_SCHEMA_VERSION,
  usageCommand,
} from "../../cli/UsageCommands";
import { readStoredHarnessQuotaSnapshots } from "../../core/harness/shared/usage/HarnessUsageService";
import type { CliWorkspaceBootstrap } from "../../cli/CliWorkspaceBootstrap";

suite("usage command", () => {
  let root: string;
  const now = new Date(2026, 10, 30, 12).getTime();
  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "usage-cli-"));
  });
  teardown(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  async function run(
    json: boolean,
    enabled = true,
    harness?: string
  ): Promise<string> {
    let output = "";
    await usageCommand(
      { json, harness },
      {
        writeOut: (message) => {
          output = message;
        },
      },
      {
        bootstrap: async () =>
          ({ workspaceRoot: root }) as CliWorkspaceBootstrap,
        enabled: () => enabled,
        now: () => now,
        readQuotas: () =>
          readStoredHarnessQuotaSnapshots(path.join(root, "quota.json")),
        readBuckets: async () => ({
          daily: {
            "2026-11-30": {
              "codex-cli": {
                input: 1000,
                output: 500,
                total: 1500,
                costUsd: 1.25,
                since: now,
              },
            },
          },
          weekly: {},
          monthly: {},
        }),
      }
    );
    return output;
  }
  async function snapshot(fetchedAt: number): Promise<void> {
    await fs.writeFile(
      path.join(root, "quota.json"),
      JSON.stringify({
        schemaVersion: CLI_USAGE_JSON_SCHEMA_VERSION,
        snapshots: {
          "codex-cli": {
            harnessId: "codex-cli",
            source: "app-server",
            fetchedAt,
            staleAfterMs: 10000,
            windows: [
              {
                label: "Primary",
                percentUsed: 40,
                remaining: 60,
                limit: 100,
                unit: "percent",
                resetAt: now + 5000,
              },
            ],
          },
        },
      })
    );
  }
  test("renders populated quota and observed usage in human and JSON output", async () => {
    await snapshot(now);
    const output = await run(false, true, "codex-cli");
    assert.match(output, /Primary: 40% used, 60\/100 remaining/);
    assert.match(output, /daily: 1\.5k tokens, ≈\$1\.25/);
    const result = JSON.parse(await run(true, true, "codex-cli"));
    assert.strictEqual(result.schemaVersion, CLI_USAGE_JSON_SCHEMA_VERSION);
    assert.strictEqual(result.harnesses.length, 1);
    assert.strictEqual(result.harnesses[0].quota.windows[0].percentUsed, 40);
    assert.strictEqual(result.harnesses[0].observed.daily.total, 1500);
  });
  test("marks stale windows and handles missing snapshots", async () => {
    await snapshot(now - 20000);
    assert.match(await run(false, true, "codex-cli"), /stale/);
    assert.strictEqual(
      JSON.parse(await run(true, true, "codex-cli")).harnesses[0].quota.stale,
      true
    );
    await fs.unlink(path.join(root, "quota.json"));
    assert.match(
      await run(false, true, "codex-cli"),
      /No stored quota windows/
    );
    assert.strictEqual(
      JSON.parse(await run(true, true, "codex-cli")).harnesses[0].quota,
      undefined
    );
  });
  test("omits usage when disabled and rejects invalid harnesses", async () => {
    assert.match(await run(false, false), /disabled/);
    assert.deepStrictEqual(JSON.parse(await run(true, false)), {
      schemaVersion: CLI_USAGE_JSON_SCHEMA_VERSION,
      enabled: false,
    });
    await assert.rejects(run(false, true, "invalid"), /Invalid harness/);
  });
});
