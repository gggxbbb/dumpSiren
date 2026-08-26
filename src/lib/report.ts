import { statSync } from "node:fs";
import { extname } from "node:path";
import type { Store } from "../types.js";
import { existingTarget } from "./disk.js";

/**
 * Shared library-on-disk computations (ADR-0007): the `status` and `verify`
 * CLI commands and the MCP `library_status` / `verify_files` tools all report
 * the same numbers, so the computation lives here as pure functions over the
 * Store interface plus the `existingTarget` disk seam. Presentation (CLI)
 * and protocol framing (MCP) stay with their callers.
 */

/** Aggregate of the library against the download directory. */
export interface LibraryStatusReport {
  total: number;
  downloaded: number;
  toDownload: number;
  /** Bytes measured from the real files on disk. */
  downloadedBytes: number;
  /** Sum of the sync-recorded sizes of the missing Songs. */
  remainingBytes: number;
  /** Missing Songs with no recorded size — excluded from remainingBytes. */
  unknownSizeCount: number;
}

export function computeLibraryStatus(store: Store, dir: string): LibraryStatusReport {
  const songs = store.library();
  let downloaded = 0;
  let downloadedBytes = 0;
  let remainingBytes = 0;
  let unknownSizeCount = 0;

  for (const song of songs) {
    const path = existingTarget(song, dir);
    if (path !== null) {
      downloaded += 1;
      try {
        downloadedBytes += statSync(path).size;
      } catch {
        // transient stat failure: count the song, skip its bytes
      }
    } else if (song.sizeBytes !== null) {
      remainingBytes += song.sizeBytes;
    } else {
      unknownSizeCount += 1;
    }
  }

  return {
    total: songs.length,
    downloaded,
    toDownload: songs.length - downloaded,
    downloadedBytes,
    remainingBytes,
    unknownSizeCount,
  };
}

/** One on-disk file whose size disagrees with the sync-recorded size. */
export interface VerifyMismatch {
  name: string;
  cid: string;
  path: string;
  expected: number;
  actual: number;
}

/** Per-Song verification against sync-recorded sizes. */
export interface VerifyReport {
  total: number;
  ok: number;
  missing: { name: string; cid: string }[];
  mismatches: VerifyMismatch[];
  /** Converted .flac files and Songs with no recorded size cannot be size-checked. */
  unverified: number;
}

export function computeVerifyReport(store: Store, dir: string): VerifyReport {
  const songs = store.library();
  const missing: { name: string; cid: string }[] = [];
  const mismatches: VerifyMismatch[] = [];
  let ok = 0;
  let unverified = 0;

  for (const song of songs) {
    const path = existingTarget(song, dir);
    if (path === null) {
      missing.push({ name: song.name, cid: song.cid });
      continue;
    }
    // sizeBytes records the source wav payload; a converted .flac legitimately differs.
    if (song.sizeBytes === null || extname(path).toLowerCase() === ".flac") {
      unverified += 1;
      continue;
    }
    let actual: number;
    try {
      actual = statSync(path).size;
    } catch {
      missing.push({ name: song.name, cid: song.cid });
      continue;
    }
    if (actual === song.sizeBytes) {
      ok += 1;
    } else {
      mismatches.push({
        name: song.name,
        cid: song.cid,
        path,
        expected: song.sizeBytes,
        actual,
      });
    }
  }

  return { total: songs.length, ok, missing, mismatches, unverified };
}
