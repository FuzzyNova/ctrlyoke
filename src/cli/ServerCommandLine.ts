import { Command, Option } from "commander";
import {
  configService,
  type CtrlYokeConfigService,
} from "../config/CtrlYokeConfigService";
import { SETTING_PATHS } from "../types/DashboardConstants";
import { REPLACED_HOST_INSTANCE_ID_ENV } from "../utils/LockSafetyPrimitives";
import { registerServerCommand } from "./ServerCommandDefinitions";

export interface ServerCommandLine {
  executable: string;
  args: string[];
  environment: NodeJS.ProcessEnv;
  cwd: string;
}

const SETTING_PATH_BY_ATTRIBUTE: Readonly<Record<string, string>> = {
  port: SETTING_PATHS.SERVER_PORT,
  bind: SETTING_PATHS.SERVER_BIND_ADDRESS,
  https: SETTING_PATHS.SERVER_TLS_ENABLED,
  cert: SETTING_PATHS.SERVER_TLS_CERT_PATH,
  key: SETTING_PATHS.SERVER_TLS_KEY_PATH,
  theme: SETTING_PATHS.SERVER_THEME,
};

const DROPPED_OPTIONS = new Set(["open", "regenerateToken"]);

function serverOptions(): readonly Option[] {
  const program = new Command();
  registerServerCommand(program, { server: async () => undefined });
  return program.commands.find((command) => command.name() === "server")!
    .options;
}

/** Build the argv and environment for replacing the current server process. */
export function rebuildServerCommandLine(options: {
  argv?: readonly string[];
  execArgv?: readonly string[];
  execPath?: string;
  environment?: NodeJS.ProcessEnv;
  config?: Pick<CtrlYokeConfigService, "getCliOverlaySeedPaths">;
  replacedHostInstanceId: string;
}): ServerCommandLine {
  const argv = [...(options.argv ?? process.argv)];
  const script = argv[1];
  if (!script)
    throw new Error("Cannot restart ctrlyoke without its entry script.");
  const args = argv.slice(2);
  const definitions = serverOptions().map((option) => ({
    option,
    attribute: option.attributeName(),
    long: option.long,
    short: option.short,
    takesValue: option.required || option.optional,
  }));
  const seedPaths = new Set(
    (options.config ?? configService).getCliOverlaySeedPaths()
  );
  const result: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const equals = token.indexOf("=");
    const flag = equals >= 0 ? token.slice(0, equals) : token;
    const definition = definitions.find(
      ({ long, short, takesValue }) =>
        flag === long ||
        flag === short ||
        (takesValue && !!short && flag.startsWith(short)) ||
        (long && flag.startsWith("--no-") && `--${flag.slice(5)}` === long)
    );
    if (!definition) {
      result.push(token);
      continue;
    }
    const { attribute, long, short, takesValue } = definition;
    const negated = !!long && flag === `--no-${long.slice(2)}`;
    const path = SETTING_PATH_BY_ATTRIBUTE[attribute];
    const shouldDrop =
      DROPPED_OPTIONS.has(attribute) || (!!path && !seedPaths.has(path));
    const inlineValue = equals >= 0;
    const shortAttachedValue =
      !!short && flag.startsWith(short) && flag !== short;
    const consumesNext = takesValue && !inlineValue && !shortAttachedValue;
    if (shouldDrop) {
      if (consumesNext) index += 1;
      continue;
    }
    result.push(token);
    if (consumesNext && index + 1 < args.length) result.push(args[++index]);
    if (negated) continue;
  }

  // Keep the original script path (including npm's bin symlink) and Node flags.
  return {
    executable: options.execPath ?? process.execPath,
    args: [...(options.execArgv ?? process.execArgv), script, ...result],
    environment: {
      ...(options.environment ?? process.env),
      [REPLACED_HOST_INSTANCE_ID_ENV]: options.replacedHostInstanceId,
    },
    cwd: process.cwd(),
  };
}

/** All declared server flags must be represented by this restart policy. */
export function getUnclassifiedServerFlags(): string[] {
  return serverOptions()
    .map((option) => option.attributeName())
    .filter(
      (attribute) =>
        !DROPPED_OPTIONS.has(attribute) &&
        !Object.hasOwn(SETTING_PATH_BY_ATTRIBUTE, attribute) &&
        !["cwd", "strictPort", "verbose"].includes(attribute)
    );
}
