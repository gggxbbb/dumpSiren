import { formatBytes } from "../../lib/format.js";
import { computeLibraryStatus } from "../../lib/report.js";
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
  const status = computeLibraryStatus(store, args.dir);
  ui.section("Status", args.dir);
  ui.result(`${status.total} songs · ${status.downloaded} downloaded · ${status.toDownload} to go`);
  ui.result(`On disk: ${formatBytes(status.downloadedBytes)}`);
  if (status.toDownload > 0) {
    ui.result(
      status.remainingBytes > 0
        ? `Remaining to download: ${formatBytes(status.remainingBytes)}`
        : `Remaining to download: ${status.toDownload} songs (size unknown — run sync to record sizes)`,
    );
    if (status.unknownSizeCount > 0) {
      ui.muted(`${status.unknownSizeCount} missing song(s) with unknown size not in the remaining estimate`);
    }
  }
}
