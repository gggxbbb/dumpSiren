import { existsSync } from "node:fs";
import { targetPath } from "../download/downloader.js";
import type { LibraryRow } from "../types.js";

/**
 * First on-disk target satisfying the wav/flac interchangeability rule
 * (ADR-0004) — mirrors the downloader's skip checks. Returns the wav path
 * when present, else the flac path, else null. Shared by download (skip
 * accounting), status, and verify.
 */
export function existingTarget(song: LibraryRow, dir: string): string | null {
  const wav = targetPath(song, dir, "wav");
  if (existsSync(wav)) return wav;
  const flac = targetPath(song, dir, "flac");
  return existsSync(flac) ? flac : null;
}
