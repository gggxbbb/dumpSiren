import {
  configPath,
  isConfigKey,
  loadConfig,
  unsetConfig,
  writeConfig,
  type ConfigKey,
} from "../../lib/config.js";
import type { UI } from "../presentation/index.js";

export type ConfigAction = "get" | "set" | "unset";

export interface ConfigArgs {
  action: ConfigAction;
  key?: string;
  value?: string;
}

/**
 * `config` command: view and edit persistent defaults. `get` is result data
 * (stdout, scriptable); `set`/`unset` confirm on err. Key validation is a
 * hard error (exit 1); a missing value for `get` is a plain "not set" line.
 */
export function runConfig(args: ConfigArgs, ui: UI): void {
  if (args.action === "get") {
    const config = loadConfig();
    if (args.key === undefined) {
      const keys = Object.keys(config) as ConfigKey[];
      if (keys.length === 0) {
        ui.muted(`no config values stored (${configPath()})`);
        return;
      }
      for (const key of keys) {
        const value = config[key];
        if (value !== undefined) ui.result(`${key}=${value}`);
      }
      return;
    }
    if (!isConfigKey(args.key)) {
      ui.error(`unknown config key "${args.key}" — expected db | dir | ffmpeg`);
      process.exitCode = 1;
      return;
    }
    const value = config[args.key];
    if (value === undefined) {
      ui.muted(`${args.key} is not set (${configPath()})`);
      return;
    }
    ui.result(value);
    return;
  }

  if (args.action === "set") {
    if (args.key === undefined || !isConfigKey(args.key)) {
      ui.error("usage: dumpsiren config set <db|dir|ffmpeg> <value>");
      process.exitCode = 1;
      return;
    }
    if (args.value === undefined || args.value === "") {
      ui.error(`missing value for ${args.key}`);
      process.exitCode = 1;
      return;
    }
    writeConfig({ [args.key]: args.value });
    ui.success(`config ${args.key} = ${args.value}`);
    return;
  }

  // unset
  if (args.key === undefined || !isConfigKey(args.key)) {
    ui.error("usage: dumpsiren config unset <db|dir|ffmpeg>");
    process.exitCode = 1;
    return;
  }
  if (loadConfig()[args.key] === undefined) {
    ui.muted(`${args.key} is not set`);
    return;
  }
  unsetConfig(args.key);
  ui.success(`config ${args.key} removed`);
}
