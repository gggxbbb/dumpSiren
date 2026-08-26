import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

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
export function loadConfig(home: string = homedir()): Config {
  const raw = readRawConfig();
  const out: Config = {};
  for (const key of CONFIG_KEYS) {
    const value = raw[key];
    if (value !== undefined) out[key] = expandHome(value, home);
  }
  return absolutizeConfigPaths(out, home);
}

/**
 * The config file exactly as stored: no `~/` expansion, no home-anchoring.
 * Missing or malformed files read as an empty config — a bad file must never
 * break a command that could otherwise run. Read-modify-write operations
 * merge against this raw form so untouched values are persisted verbatim.
 */
function readRawConfig(): Config {
  try {
    const raw = JSON.parse(readFileSync(configPath(), "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null) return {};
    const out: Config = {};
    for (const key of CONFIG_KEYS) {
      const value = (raw as Record<string, unknown>)[key];
      if (typeof value === "string" && value.trim() !== "") {
        out[key] = value.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Home-anchor the path-valued config keys (`db`, `dir`) — one convention
 * shared by CLI and MCP (ADR-0007): `~/` is expanded against `home`, and a
 * relative value is resolved against `home` rather than the caller's cwd.
 * `ffmpeg` is a binary path, not a library path, and is left untouched.
 */
export function absolutizeConfigPaths(config: Config, home: string): Config {
  const out: Config = { ...config };
  for (const key of ["db", "dir"] as const) {
    const value = out[key];
    if (value === undefined) continue;
    const expanded = expandHome(value, home);
    out[key] = isAbsolute(expanded) ? expanded : join(home, expanded);
  }
  return out;
}

/** `~/foo` → `<home>/foo`; `~` → `<home>`; anything else unchanged. */
export function expandHome(value: string, home: string = homedir()): string {
  if (value === "~") return home;
  if (value.startsWith("~/")) return join(home, value.slice(2));
  return value;
}

/** Merge `updates` into the stored config (read-modify-write) and return it. */
export function writeConfig(updates: Partial<Record<ConfigKey, string>>): Config {
  const path = configPath();
  const next: Config = { ...readRawConfig(), ...updates };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** Remove one key from the stored config and return the resulting config. */
export function unsetConfig(key: ConfigKey): Config {
  const path = configPath();
  const next: Config = { ...readRawConfig() };
  delete next[key];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
