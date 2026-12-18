import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { Command } from "commander";
import {
  registerRunCommand,
  registerRunScopedCommands,
} from "../../cli/CliRunCommandDefinitions";
import { VAR_SUBSTITUTION_POLICY } from "../../utils/VarSubstitutionPolicy";

suite("CLI run command definitions", () => {
  test("every execution setting in run help exists in the settings schema", () => {
    const program = new Command();
    registerRunCommand(program, async () => {});

    const runCommand = program.commands.find(
      (command) => command.name() === "run"
    );
    assert.ok(runCommand, "run command should be registered");

    const settingsSchemaPath = path.resolve(
      __dirname,
      "../../../schemas/settings-schema.json"
    );
    const settingsSchema = JSON.parse(
      fs.readFileSync(settingsSchemaPath, "utf-8")
    ) as {
      properties: {
        execution: { properties: Record<string, unknown> };
      };
    };
    const executionProperties = settingsSchema.properties.execution.properties;
    const executionSettingNames = new Set(
      runCommand.helpInformation().match(/execution\.[A-Za-z][A-Za-z0-9]*/gu) ??
        []
    );

    assert.ok(
      executionSettingNames.size > 0,
      "run help should mention at least one execution setting"
    );
    for (const settingName of executionSettingNames) {
      const propertyName = settingName.slice("execution.".length);
      assert.ok(
        Object.prototype.hasOwnProperty.call(executionProperties, propertyName),
        `${settingName} from run help must exist in schemas/settings-schema.json`
      );
    }
  });

  test("--var help names every field in the substitution policy", () => {
    const program = new Command();
    registerRunCommand(program, async () => {});
    const runCommand = program.commands.find(
      (command) => command.name() === "run"
    );
    assert.ok(runCommand);
    const help = runCommand.helpInformation();
    for (const field of Object.keys(VAR_SUBSTITUTION_POLICY)) {
      assert.ok(help.includes(field), `--var help omits ${field}`);
    }
  });

  test("--reasoning-effort accepts lowercase tokens and rejects invalid values", () => {
    const program = new Command();
    registerRunCommand(program, async () => {});
    const runCommand = program.commands.find(
      (command) => command.name() === "run"
    );
    assert.ok(runCommand);
    runCommand.exitOverride();
    runCommand.parse(["node", "run", "--reasoning-effort", "high"]);
    for (const invalid of ["HIGH", "has space"]) {
      const command = new Command();
      registerRunCommand(command, async () => {});
      const run = command.commands.find((entry) => entry.name() === "run");
      assert.ok(run);
      run.exitOverride();
      assert.throws(
        () => run.parse(["node", "run", "--reasoning-effort", invalid]),
        /lowercase token/u
      );
    }
  });

  test("--wait-for-quota is registered on run, rerun, continue, and append", () => {
    const program = new Command();
    const noop = async () => {};
    registerRunCommand(program, noop);
    registerRunScopedCommands(program, {
      rerun: noop,
      append: noop,
      continue: noop,
    });
    for (const name of ["run", "rerun", "continue", "append"]) {
      const command = program.commands.find((entry) => entry.name() === name);
      assert.ok(command, `${name} should be registered`);
      assert.ok(
        command.options.some((option) => option.long === "--wait-for-quota"),
        `${name} should accept --wait-for-quota`
      );
    }
  });
});
