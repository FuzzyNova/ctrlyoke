import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import {
  CLI_DISTRIBUTIONS,
  CLI_DISTRIBUTION_LABELS,
  getCliDistribution,
  INSTALLATION_KIND_LABELS,
} from "../../utils/CliAboutInfo";

suite("CliAboutInfo", () => {
  let tempRoot: string;

  setup(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-about-info-"));
  });

  teardown(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  test("detects npm and VS Code extension distributions", async () => {
    const npmRoot = path.join(tempRoot, "npm");
    const extensionRoot = path.join(tempRoot, "extension");
    await fs.mkdir(npmRoot);
    await fs.mkdir(extensionRoot);
    await fs.writeFile(
      path.join(npmRoot, "package.json"),
      JSON.stringify({ name: "ctrlyoke" })
    );
    await fs.writeFile(
      path.join(extensionRoot, "package.json"),
      JSON.stringify({ engines: { vscode: "^1" } })
    );

    assert.strictEqual(getCliDistribution(npmRoot), CLI_DISTRIBUTIONS.NPM);
    assert.strictEqual(
      getCliDistribution(extensionRoot),
      CLI_DISTRIBUTIONS.VSCODE_EXTENSION
    );
  });

  test("exports the labels shared by the CLI and browser", () => {
    assert.strictEqual(
      CLI_DISTRIBUTION_LABELS[CLI_DISTRIBUTIONS.NPM],
      "npm package"
    );
    assert.strictEqual(
      CLI_DISTRIBUTION_LABELS[CLI_DISTRIBUTIONS.VSCODE_EXTENSION],
      "bundled with the VS Code extension"
    );
    assert.strictEqual(INSTALLATION_KIND_LABELS.cli, "CLI");
    assert.strictEqual(
      INSTALLATION_KIND_LABELS["vscode-extension"],
      "VS Code extension"
    );
  });
});
