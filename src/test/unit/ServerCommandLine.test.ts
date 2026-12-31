import * as assert from "assert";
import { suite, test } from "mocha";
import { CtrlYokeConfigService } from "../../config/CtrlYokeConfigService";
import { SETTING_PATHS } from "../../types/DashboardConstants";
import {
  getUnclassifiedServerFlags,
  rebuildServerCommandLine,
} from "../../cli/ServerCommandLine";
import { REPLACED_HOST_INSTANCE_ID_ENV } from "../../utils/LockSafetyPrimitives";

const seeded = [
  SETTING_PATHS.SERVER_PORT,
  SETTING_PATHS.SERVER_BIND_ADDRESS,
  SETTING_PATHS.SERVER_TLS_ENABLED,
  SETTING_PATHS.SERVER_TLS_CERT_PATH,
  SETTING_PATHS.SERVER_TLS_KEY_PATH,
  SETTING_PATHS.SERVER_THEME,
];

function build(args: string[], paths = seeded) {
  const config = new CtrlYokeConfigService();
  config.setCliOverlay({}, paths);
  return rebuildServerCommandLine({
    argv: ["node", "/npm/bin/ctrlyoke", ...args],
    execArgv: ["--inspect=9230", "--conditions=development"],
    execPath: "/node",
    environment: { CTRLYOKE_LICENSE_KEY_FILE: "/run/secrets/key" },
    config,
    replacedHostInstanceId: "old-host",
  });
}

suite("ServerCommandLine", () => {
  test("drops open and regenerate-token in separated and equals forms", () => {
    for (const dropped of [
      "--open",
      "--open=true",
      "--regenerate-token",
      "--regenerate-token=true",
    ]) {
      assert.deepStrictEqual(build(["server", dropped, "--strict-port"]).args, [
        "--inspect=9230",
        "--conditions=development",
        "/npm/bin/ctrlyoke",
        "server",
        "--strict-port",
      ]);
    }
  });

  test("drops released flags, including negated flags, without treating generated certs as flags", () => {
    const command = build(
      [
        "server",
        "--port",
        "4733",
        "-p",
        "4734",
        "-p=4735",
        "-p4736",
        "--https",
        "--no-https",
        "--cert",
        "generated.pem",
        "--strict-port",
      ],
      [SETTING_PATHS.SERVER_TLS_CERT_PATH]
    );
    assert.deepStrictEqual(command.args.slice(3), [
      "server",
      "--cert",
      "generated.pem",
      "--strict-port",
    ]);
    const generatedCertificate = build(
      ["server", "--strict-port"],
      [SETTING_PATHS.SERVER_TLS_CERT_PATH, SETTING_PATHS.SERVER_TLS_KEY_PATH]
    );
    assert.ok(!generatedCertificate.args.includes("--cert"));
    assert.ok(!generatedCertificate.args.includes("--key"));
  });

  test("keeps seeded values and consumes values that look like flags", () => {
    assert.deepStrictEqual(
      build([
        "server",
        "--bind",
        "--strict-port",
        "--port=5432",
        "-p",
        "7000",
      ]).args.slice(3),
      ["server", "--bind", "--strict-port", "--port=5432", "-p", "7000"]
    );
    assert.ok(build(["server", "-p7000"]).args.includes("-p7000"));
  });

  test("keeps flags before and after server, Node options, script link, cwd, and environment", () => {
    const command = build(["--verbose", "server", "--strict-port"]);
    assert.strictEqual(command.executable, "/node");
    assert.strictEqual(command.cwd, process.cwd());
    assert.deepStrictEqual(command.args, [
      "--inspect=9230",
      "--conditions=development",
      "/npm/bin/ctrlyoke",
      "--verbose",
      "server",
      "--strict-port",
    ]);
    assert.strictEqual(
      command.environment.CTRLYOKE_LICENSE_KEY_FILE,
      "/run/secrets/key"
    );
    assert.strictEqual(command.environment.CTRLYOKE_LICENSE_KEY, undefined);
    assert.strictEqual(
      command.environment[REPLACED_HOST_INSTANCE_ID_ENV],
      "old-host"
    );
  });

  test("requires an explicit restart policy for every declared server flag", () => {
    assert.deepStrictEqual(getUnclassifiedServerFlags(), []);
  });
});
