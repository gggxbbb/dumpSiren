import type { TerminalCaps } from "./index.js";

/** Streams consulted for TTY detection; values only need an optional boolean `isTTY`. */
export interface CapStreams { in: unknown; out: unknown; err: unknown }

const isTTY = (stream: unknown): boolean =>
  typeof stream === "object" && stream !== null && "isTTY" in stream && stream.isTTY === true;

const isCI = (env: NodeJS.ProcessEnv): boolean => {
  const ci = env.CI;
  return ci !== undefined && ci !== "" && ci !== "0" && ci !== "false";
};

/** NO_COLOR / FORCE_COLOR / TERM=dumb 判定;FORCE_COLOR 优先于 NO_COLOR。 */
const colorSupported = (env: NodeJS.ProcessEnv, out: unknown): boolean => {
  const force = env.FORCE_COLOR;
  if (force !== undefined) return force !== "0" && force !== "false";
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.TERM === "dumb") return false;
  return isTTY(out);
};

/** 与 is-unicode-supported(clack 内置同款)相同的判定,参数化以便测试。 */
const unicodeSupported = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean => {
  if (platform !== "win32") return env.TERM !== "linux"; // Linux console (kernel)
  return isCI(env)
    || Boolean(env.WT_SESSION) // Windows Terminal
    || Boolean(env.TERMINUS_SUBLIME) // Terminus (<0.2.27)
    || env.ConEmuTask === "{cmd::Cmder}" // ConEmu and cmder
    || env.TERM_PROGRAM === "Terminus-Sublime"
    || env.TERM_PROGRAM === "vscode"
    || env.TERM === "xterm-256color"
    || env.TERM === "alacritty"
    || env.TERMINAL_EMULATOR === "JetBrains-JediTerm";
};

export function detectCaps(
  env: NodeJS.ProcessEnv = process.env,
  streams: CapStreams = { in: process.stdin, out: process.stdout, err: process.stderr },
  platform: NodeJS.Platform = process.platform,
): TerminalCaps {
  const interactive = isTTY(streams.out) && isTTY(streams.err) && !isCI(env);
  return {
    interactive,
    prompts: interactive && isTTY(streams.in),
    color: colorSupported(env, streams.out),
    unicode: unicodeSupported(env, platform),
  };
}
