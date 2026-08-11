import { performance } from "node:perf_hooks";
import { createSirenApi } from "../../siren/api.js";
import { runSync } from "../../sync/sync.js";
import type { SirenApi, Store } from "../../types.js";
import type { UI } from "../presentation/index.js";

/**
 * `sync` command: full-refresh the local mirror with a spinner following the
 * songs/albums phases. All output is decoration → err; sync emits no result
 * data, so stdout stays untouched. Business call and exit-code semantics are
 * unchanged from the pre-presentation cli.ts.
 */
export async function runSyncCommand(
  store: Store,
  dbPath: string,
  ui: UI,
  api: SirenApi = createSirenApi(),
): Promise<void> {
  ui.section("Syncing SIREN metadata", dbPath);
  const spinner = ui.spinner("Fetching song and album lists");
  let songsTotal = 0;
  let albumsTotal = 0;
  const started = performance.now();

  try {
    await runSync(api, store, (p) => {
      if (p.phase === "songs") {
        songsTotal = p.total;
        spinner.update(`Songs ${p.fetched}/${p.total}`);
      } else {
        albumsTotal = p.total;
        spinner.update(`Albums ${p.fetched}/${p.total}`);
      }
    });
  } catch (err) {
    spinner.fail("Sync failed");
    const detail = err instanceof Error ? err.message : String(err);
    for (const line of detail.split("\n")) ui.muted(`    ${line}`);
    process.exitCode = 1;
    return;
  }

  const elapsed = ((performance.now() - started) / 1000).toFixed(1);
  spinner.stop(`Sync complete · ${songsTotal} songs · ${albumsTotal} albums · ${elapsed}s`);
}
