import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * Resolve the ffmpeg binary (ADR-0004): an explicit `--ffmpeg <path>` wins and
 * MUST exist (a bogus explicit path is a hard error); otherwise fall back to a
 * PATH lookup (`where` on win32, `which` elsewhere). Returns undefined when no
 * ffmpeg is resolvable — callers then use the wav + sidecar fallback.
 */
export function resolveFfmpeg(explicit?: string): string | undefined {
  if (explicit !== undefined) {
    if (!existsSync(explicit)) {
      throw new Error(`--ffmpeg: no such file: ${explicit}`);
    }
    return explicit;
  }
  const tool = process.platform === "win32" ? "where" : "which";
  try {
    const out = execFileSync(tool, ["ffmpeg"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const first = out.split(/\r?\n/, 1)[0]?.trim();
    return first ? first : undefined;
  } catch {
    return undefined;
  }
}

/**
 * First line of `<binary> -version` (e.g. "ffmpeg version 6.1.1-3ubuntu2 …");
 * null when the probe fails. Best-effort — never throws.
 */
export function ffmpegVersion(binary: string): string | null {
  try {
    const out = execFileSync(binary, ["-version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.split(/\r?\n/, 1)[0]?.trim() || null;
  } catch {
    return null;
  }
}

