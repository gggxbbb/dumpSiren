import { statSync } from "node:fs";
import { existingTarget } from "../../lib/disk.js";
import { formatBytes } from "../../lib/format.js";
import type { Store } from "../../types.js";
import type { UI } from "../presentation/index.js";

export interface StatusArgs {
  dir: string;
}

/**
 * `status` command: summarize the library against the download directory —
 * how many Songs are on disk, how much space they occupy (measured from the
 * real files), and how much remains to download (sum of the sync-recorded
 * sizes of the missing Songs). The numbers are the command's result → stdout.
 */
export async function runStatus(args: StatusArgs, store: Store, ui: UI): Promise<void> {
  const songs = store.library();
  let downloaded = 0;
  let downloadedBytes = 0;
  let remainingBytes = 0;
  let unknownSizeCount = 0;

  for (const song of songs) {
    const path = existingTarget(song, args.dir);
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

  const toDownload = songs.length - downloaded;
  ui.section("Status", args.dir);
  ui.result(`${songs.length} songs · ${downloaded} downloaded · ${toDownload} to go`);
  ui.result(`On disk: ${formatBytes(downloadedBytes)}`);
  if (toDownload > 0) {
    ui.result(
      remainingBytes > 0
        ? `Remaining to download: ${formatBytes(remainingBytes)}`
        : `Remaining to download: ${toDownload} songs (size unknown — run sync to record sizes)`,
    );
    if (unknownSizeCount > 0) {
      ui.muted(`${unknownSizeCount} missing song(s) with unknown size not in the remaining estimate`);
    }
  }
}
