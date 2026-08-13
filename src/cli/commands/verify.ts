import { statSync } from "node:fs";
import { extname } from "node:path";
import { existingTarget } from "../../lib/disk.js";
import { formatBytes } from "../../lib/format.js";
import type { Store } from "../../types.js";
import type { UI } from "../presentation/index.js";

export interface VerifyArgs {
  dir: string;
}

interface SizeMismatch {
  name: string;
  cid: string;
  path: string;
  expected: number;
  actual: number;
}

/**
 * `verify` command: compare every on-disk Song against its sync-recorded size.
 * A missing file, or a wav whose on-disk size ≠ sizeBytes, is a problem
 * (exit 1). A converted .flac, or a Song with no recorded size, cannot be
 * size-checked — counted as unverifiable, not an error. The report is the
 * command's result → stdout.
 */
export async function runVerify(args: VerifyArgs, store: Store, ui: UI): Promise<void> {
  const songs = store.library();
  const missing: { name: string; cid: string }[] = [];
  const mismatch: SizeMismatch[] = [];
  let ok = 0;
  let unverified = 0;

  for (const song of songs) {
    const path = existingTarget(song, args.dir);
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
      mismatch.push({ name: song.name, cid: song.cid, path, expected: song.sizeBytes, actual });
    }
  }

  ui.section("Verify", args.dir);
  ui.result(`${songs.length} songs checked`);
  ui.result(`OK: ${ok}`);
  ui.result(`Missing: ${missing.length}`);
  ui.result(`Size mismatch: ${mismatch.length}`);
  ui.result(`Unverifiable (FLAC or no recorded size): ${unverified}`);
  for (const m of missing) ui.result(`  missing: ${m.name} (${m.cid})`);
  for (const m of mismatch) {
    ui.result(
      `  mismatch: ${m.name} (${m.cid}) — expected ${formatBytes(m.expected)}, found ${formatBytes(m.actual)}`,
    );
    ui.result(`    ${m.path}`);
  }
  if (missing.length > 0 || mismatch.length > 0) process.exitCode = 1;
}
