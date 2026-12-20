#!/usr/bin/env node

/**
 * ctrlyoke Developer Chores Automation
 *
 * Automates common maintenance tasks for ctrlyoke development.
 *
 * Usage:
 *   npm run chores                    # Interactive mode
 *   npm run chores -- --task all      # Run all automated chores
 *   npm run chores -- --task update-deps
 *   npm run chores -- --help
 */

import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, "..");

// ANSI color codes
const colors = {
  reset: "\x1b[0m",
  bright: "\x1b[1m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
};

function log(message, color = colors.reset) {
  console.log(`${color}${message}${colors.reset}`);
}

function logHeader(message) {
  console.log();
  log(`${"=".repeat(60)}`, colors.cyan);
  log(`${message}`, colors.bright + colors.cyan);
  log(`${"=".repeat(60)}`, colors.cyan);
  console.log();
}

function logSuccess(message) {
  log(`✓ ${message}`, colors.green);
}

function logError(message) {
  log(`✗ ${message}`, colors.red);
}

function logWarning(message) {
  log(`⚠ ${message}`, colors.yellow);
}

function logInfo(message) {
  log(`ℹ ${message}`, colors.blue);
}

/**
 * Run a command and return a promise
 */
function runCommand(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT_DIR,
      stdio: "inherit",
      shell: true,
      ...options,
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Command failed with exit code ${code}`));
      }
    });

    child.on("error", reject);
  });
}

/**
 * Run a command and resolve with its stdout ("" if it fails to run).
 */
function captureCommandOutput(command, args = []) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: ROOT_DIR,
      stdio: ["ignore", "pipe", "ignore"],
      shell: true,
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.on("close", () => resolve(output));
    child.on("error", () => resolve(""));
  });
}

/**
 * Check if CLI tool is installed
 */
async function checkCliInstalled(command, name) {
  try {
    await runCommand(command, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    logWarning(`${name} CLI not installed`);
    return false;
  }
}

/**
 * Task: Update dependencies
 */
async function updateDependencies() {
  logHeader("Updating Dependencies");

  try {
    logInfo("Checking for outdated packages...");
    await runCommand("npm", ["outdated"]).catch(() => {
      // npm outdated returns non-zero if packages are outdated, that's fine
    });

    console.log();
    logInfo("Updating packages...");
    await runCommand("npm", ["update"]);

    console.log();
    logInfo("Running security audit...");
    await runCommand("npm", ["audit"]).catch(() => {
      // npm audit returns non-zero if vulnerabilities found
    });

    console.log();
    logInfo("Attempting to fix vulnerabilities...");
    await runCommand("npm", ["audit", "fix"]).catch(() => {
      logWarning("Some vulnerabilities could not be auto-fixed");
    });

    console.log();
    logSuccess("Dependencies updated");
    logInfo("Don't forget to test: npm run compile && npm test");
  } catch (error) {
    logError(`Failed to update dependencies: ${error.message}`);
    throw error;
  }
}

/**
 * Task: Check for CLI updates
 */
async function checkCliUpdates() {
  logHeader("Checking CLI Tool Versions");

  const clis = [
    { command: "copilot", name: "GitHub Copilot CLI" },
    { command: "claude", name: "Claude Code CLI" },
    { command: "codex", name: "Codex CLI" },
    { command: "qwen", name: "Qwen CLI" },
    { command: "opencode", name: "OpenCode CLI" },
    { command: "agy", name: "Antigravity CLI" },
  ];

  for (const cli of clis) {
    const installed = await checkCliInstalled(cli.command, cli.name);
    if (installed) {
      logSuccess(`${cli.name} is installed`);
      try {
        await runCommand(cli.command, ["--version"]);
      } catch {
        // Ignore errors
      }
    }
  }

  console.log();
  console.log();
  logInfo("To update CLIs:");
  logInfo("  - Copilot CLI:     copilot update");
  logInfo("  - Claude CLI:      claude update");
  logInfo("  - Codex CLI:       codex update");
  logInfo("  - Qwen CLI:        npm install -g @qwen-code/qwen-code@latest");
  logInfo(
    "  - OpenCode CLI:    opencode upgrade (on 1.x, first switch to npm @opencode/cli)"
  );
  logInfo("  - Antigravity CLI: agy update");
}

/**
 * Task: Update CLI tools
 * Runs the native update commands for each installed CLI.
 */
async function updateClis() {
  logHeader("Updating CLI Tools");

  // Copilot CLI - native updater
  const copilotInstalled = await checkCliInstalled(
    "copilot",
    "GitHub Copilot CLI"
  );
  if (copilotInstalled) {
    logInfo("Updating Copilot CLI...");
    try {
      await runCommand("copilot", ["update"]);
      logSuccess("Copilot CLI updated");
    } catch {
      logWarning(
        "Copilot CLI update may have failed (non-zero exit is sometimes normal)"
      );
    }
  }

  console.log();

  // Claude Code - native updater
  const claudeInstalled = await checkCliInstalled("claude", "Claude Code CLI");
  if (claudeInstalled) {
    logInfo("Updating Claude Code CLI...");
    try {
      await runCommand("claude", ["update"]);
      logSuccess("Claude Code CLI updated");
    } catch {
      logWarning("Claude CLI update may have failed");
    }
  }

  console.log();

  // Codex CLI - native updater; runs npm itself for an npm install
  const codexInstalled = await checkCliInstalled("codex", "Codex CLI");
  if (codexInstalled) {
    logInfo("Updating Codex CLI...");
    try {
      await runCommand("codex", ["update"]);
      logSuccess("Codex CLI updated");
    } catch {
      logWarning("Codex CLI update failed");
    }
  }

  console.log();

  // Qwen CLI - for an npm install, `qwen update` only checks and prints the
  // npm command below rather than installing it, so install via npm first.
  // A copy from Qwen's standalone installer (~/.local/bin/qwen) can shadow
  // the npm one on PATH, and only `qwen update` updates that copy, so run it
  // afterwards too: for an npm install it is a harmless check.
  const qwenInstalled = await checkCliInstalled("qwen", "Qwen CLI");
  if (qwenInstalled) {
    logInfo("Updating Qwen CLI via npm...");
    try {
      await runCommand("npm", ["install", "-g", "@qwen-code/qwen-code@latest"]);
      logSuccess("Qwen CLI (npm) updated");
    } catch {
      logWarning("Qwen CLI npm update failed");
    }
    logInfo("Updating Qwen CLI via its own updater (standalone installs)...");
    try {
      await runCommand("qwen", ["update"]);
    } catch {
      logWarning("qwen update failed");
    }
  }

  console.log();

  // OpenCode CLI - native updater
  const opencodeInstalled = await checkCliInstalled("opencode", "OpenCode CLI");
  if (opencodeInstalled) {
    logInfo("Updating OpenCode CLI...");
    try {
      await runCommand("opencode", ["upgrade"]);
      logSuccess("OpenCode CLI updated");
    } catch {
      logWarning("OpenCode CLI upgrade may have failed");
    }
    // `opencode upgrade` never crosses a major version, so a copy from the
    // `opencode-ai` npm package or the v1 install script stays on 1.x.
    const opencodeVersion = await captureCommandOutput("opencode", [
      "--version",
    ]);
    if (/^v?1\./.test(opencodeVersion.trim())) {
      logWarning(
        `OpenCode is still ${opencodeVersion.trim()}. Releases are tested against OpenCode 2: ` +
          "run 'npm uninstall -g opencode-ai' and 'npm install -g @opencode/cli'."
      );
    }
  }

  console.log();

  // Antigravity CLI - native updater
  const antigravityInstalled = await checkCliInstalled(
    "agy",
    "Antigravity CLI"
  );
  if (antigravityInstalled) {
    logInfo("Updating Antigravity CLI...");
    try {
      await runCommand("agy", ["update"]);
      logSuccess("Antigravity CLI updated");
    } catch {
      logWarning("Antigravity CLI update may have failed");
    }
  }

  console.log();
  logInfo(
    "Run 'npm run chores -- --task check-clis' to verify versions after update"
  );
}

/**
 * Task: Sync models
 *
 * `--discover` asks each installed CLI for its models (`copilot help config`,
 * `agy models`, Claude Code's `initialize` control request, Codex's
 * app-server `model/list`) and rewrites their lists in ModelConstants.ts.
 * `npm run sync-models` then auto-derives COPILOT_CLI_MODEL_LABELS and
 * propagates everything to package.json/schema.
 */
async function syncModels() {
  logHeader("Syncing Model Registry");

  try {
    logInfo("Discovering models from the installed harness CLIs...");
    await runCommand("npm", ["run", "sync-models:discover"]);

    console.log();
    logInfo("Syncing models to package.json and schema...");
    await runCommand("npm", ["run", "sync-models"]);

    console.log();
    logSuccess("Model registry synced");
    logInfo("Files updated:");
    logInfo("  - src/utils/ModelConstants.ts");
    logInfo("  - package.json");
    logInfo("  - schemas/workflow-schema.json");
    console.log();
    logInfo("Note: YAML schema will be auto-generated on next compile");
  } catch (error) {
    logError(`Failed to sync models: ${error.message}`);
    throw error;
  }
}

/**
 * Task: Sync model pricing registry (all harnesses)
 *
 * `src/utils/ModelPricing.ts` has no hand-typed price table for any harness
 * — every harness is priced by looking the model up in a models.dev
 * registry snapshot regenerated here, read at runtime by
 * src/utils/ModelPricingRegistry.ts.
 */
async function syncModelPricing() {
  logHeader("Syncing Model Pricing Registry (all harnesses)");

  try {
    await runCommand("npm", ["run", "sync-model-pricing"]);
    console.log();
    logSuccess("Model pricing registry updated");
    logInfo("File updated:");
    logInfo("  - src/utils/generated/modelPricingRegistryData.json");
  } catch (error) {
    logError(`Failed to sync model pricing: ${error.message}`);
    throw error;
  }
}

/**
 * Task: Snapshot the skills.sh leaderboard shown before a skills search
 *
 * Needs a Vercel OIDC token (`vercel link` + `npm run vercel:env-pull`), so it is
 * not part of `all`.
 */
async function syncSkillsSnapshot() {
  logHeader("Syncing skills.sh Top Skills Snapshot");

  try {
    await runCommand("npm", ["run", "sync-skills-snapshot"]);
    console.log();
    logSuccess("skills.sh snapshot updated");
    logInfo("File updated:");
    logInfo("  - src/utils/generated/skillsShTopSkills.json");
  } catch (error) {
    logError(`Failed to sync the skills.sh snapshot: ${error.message}`);
    throw error;
  }
}

/**
 * Task: Run all checks (lint, format, test)
 */
async function runAllChecks() {
  logHeader("Running All Checks");

  try {
    logInfo("Checking TypeScript types...");
    await runCommand("npm", ["run", "typecheck"]);

    console.log();
    logInfo("Running linter...");
    await runCommand("npm", ["run", "lint"]);

    console.log();
    logInfo("Checking code formatting...");
    await runCommand("npm", ["run", "format:check"]);

    console.log();
    logInfo("Compiling extension...");
    await runCommand("npm", ["run", "compile"]);

    console.log();
    logInfo("Running tests...");
    await runCommand("npm", ["test"]);

    console.log();
    logSuccess("All checks passed!");
  } catch (error) {
    logError(`Checks failed: ${error.message}`);
    throw error;
  }
}

/**
 * Display help
 */
function showHelp() {
  console.log(`
${colors.bright}ctrlyoke Developer Chores${colors.reset}

${colors.cyan}Usage:${colors.reset}
  npm run chores                    Interactive mode (coming soon)
  npm run chores -- --task <name>   Run specific task
  npm run chores -- --help          Show this help

${colors.cyan}Available Tasks:${colors.reset}
  ${colors.green}update-deps${colors.reset}     Update dependencies and run npm audit
  ${colors.green}update-clis${colors.reset}     Update CLI tools (copilot, claude, codex, qwen, opencode, antigravity)
  ${colors.green}check-clis${colors.reset}      Check installed CLI tool versions
  ${colors.green}sync-models${colors.reset}     Discover harness CLI models + sync registry
  ${colors.green}sync-model-pricing${colors.reset}  Re-download the models.dev pricing registry for all harnesses
  ${colors.green}sync-skills-snapshot${colors.reset}  Snapshot the skills.sh leaderboard (needs a Vercel OIDC token)
  ${colors.green}check-all${colors.reset}       Run all checks (lint, format, tests)
  ${colors.green}all${colors.reset}             Run all automated chores

${colors.cyan}Examples:${colors.reset}
  npm run chores -- --task update-deps
  npm run chores -- --task update-clis
  npm run chores -- --task sync-models
  npm run chores -- --task sync-model-pricing
  npm run chores -- --task all

${colors.cyan}Manual Tasks:${colors.reset}
  One thing still requires a manual step - see ${colors.blue}CHORES.md${colors.reset} for details:
  - Updating VS Code commands (section 3)

${colors.cyan}Documentation:${colors.reset}
  See ${colors.blue}CHORES.md${colors.reset} for complete maintenance guide
`);
}

/**
 * Main function
 */
async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--help") || args.includes("-h")) {
    showHelp();
    return;
  }

  const taskIndex = args.indexOf("--task");
  const task = taskIndex !== -1 ? args[taskIndex + 1] : null;

  if (!task) {
    logError("No task specified");
    console.log();
    showHelp();
    process.exit(1);
  }

  try {
    switch (task) {
      case "update-deps":
        await updateDependencies();
        break;

      case "update-clis":
        await updateClis();
        break;

      case "check-clis":
        await checkCliUpdates();
        break;

      case "sync-models":
        await syncModels();
        break;

      case "sync-model-pricing":
        await syncModelPricing();
        break;

      case "sync-skills-snapshot":
        await syncSkillsSnapshot();
        break;

      case "check-all":
        await runAllChecks();
        break;

      case "all":
        logHeader("Running All Automated Chores");
        await updateClis();
        await syncModels();
        await syncModelPricing();
        await updateDependencies();
        await runAllChecks();
        logHeader("All Automated Chores Complete");
        logInfo("Remaining manual steps:");
        logInfo("  1. Update VS Code commands (see CHORES.md section 3)");
        break;

      default:
        logError(`Unknown task: ${task}`);
        console.log();
        showHelp();
        process.exit(1);
    }

    console.log();
    logSuccess("Task completed successfully!");
  } catch (error) {
    console.log();
    logError("Task failed!");
    process.exit(1);
  }
}

main();
