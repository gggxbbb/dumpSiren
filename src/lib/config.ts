import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * User-level persistent defaults (`dumpsiren config`). The three repeating
 * options — database path, library directory, ffmpeg binary — can be stored
 * in a JSON config file so everyday invocations stay short.
 *
 * Precedence at assembly time (cli.ts): explicit CLI flag > config file >
 * built-in default. The config module itself only reads/writes the file.
 */

export type ConfigKey = "db" | "dir" | "ffmpeg";

export const CONFIG_KEYS: readonly ConfigKey[] = ["db", "dir", "ffmpeg"];

export function isConfigKey(value: string): value is ConfigKey {
  return (CONFIG_KEYS as readonly string[]).includes(value);
}

/** Stored configuration; every value is a non-empty string. */
export type Config = Partial<Record<ConfigKey, string>>;

/**
 * Config file location. `$DUMPSIREN_CONFIG` (tests, power users) wins;
 * otherwise XDG_CONFIG_HOME or `~/.config` → `dumpsiren/config.json`.
 */
export function configPath(): string {
  const override = process.env.DUMPSIREN_CONFIG;
  if (override !== undefined && override !== "") return override;
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(base, "dumpsiren", "config.json");
}

/**
 * Read the config file. Missing or malformed files read as an empty config —
 * a bad file must never break a command that could otherwise run. Values
 * starting with `~/` get the home prefix expanded, matching shell-typed
 * arguments the user is used to.
 */
export function loadConfig(): Config {
  try {
    const raw = JSON.parse(readFileSync(configPath(), "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null) return {};
    const out: Config = {};
    for (const key of CONFIG_KEYS) {
      const value = (raw as Record<string, unknown>)[key];
      if (typeof value === "string" && value.trim() !== "") {
        out[key] = expandHome(value.trim());
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** `~/foo` → `<homedir>/foo`; `~` → `<homedir>`; anything else unchanged. */
export function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

/** Merge `updates` into the stored config (read-modify-write) and return it. */
export function writeConfig(updates: Partial<Record<ConfigKey, string>>): Config {
  const path = configPath();
  const next: Config = { ...loadConfig(), ...updates };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** Remove one key from the stored config and return the resulting config. */
export function unsetConfig(key: ConfigKey): Config {
  const path = configPath();
  const next: Config = { ...loadConfig() };
  delete next[key];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
