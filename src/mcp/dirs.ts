import { isAbsolute, join } from "node:path";

import { expandHome } from "../lib/config.js";

/**
 * Home-anchored library directory resolution for the MCP server (ADR-0007).
 *
 * MCP clients launch stdio servers from an unpredictable working directory,
 * so cwd-relative paths are unusable here. Precedence: explicit tool `dir`
 * argument > config `dir` (already home-anchored by loadConfig) > built-in
 * default `<home>/siren-library` — the CLI's `./siren-library` default
 * re-anchored to home. Pure: the home directory is passed in, never read
 * from the process.
 */
export interface LibraryDirInput {
  /** Explicit tool argument — absolute or `~/`-prefixed only. */
  dir?: string;
  /** Config `dir` value (home-anchored at load time). */
  configDir?: string;
  home: string;
}

/**
 * Effective library directory. Throws on a relative explicit `dir`: accepting
 * one would silently download into the MCP client's unpredictable cwd.
 */
export function resolveLibraryDir(input: LibraryDirInput): string {
  const { dir, configDir, home } = input;
  if (dir !== undefined) {
    if (dir === "~" || dir.startsWith("~/")) return expandHome(dir, home);
    if (isAbsolute(dir)) return dir;
    throw new Error(
      `library dir must be absolute or start with ~/ (got "${dir}") — ` +
        `MCP clients launch the server from an unpredictable working directory, ` +
        `so relative paths are rejected`,
    );
  }
  if (configDir !== undefined) return configDir;
  return join(home, "siren-library");
}
