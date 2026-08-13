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

interface CountDiff {
  added: number;
  removed: number;
}

function countDiff(before: string[], after: string[]): CountDiff {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  let added = 0;
  let removed = 0;
  for (const cid of afterSet) if (!beforeSet.has(cid)) added += 1;
  for (const cid of beforeSet) if (!afterSet.has(cid)) removed += 1;
  return { added, removed };
}

/** `+12/-3 songs`, `-3 songs`, or null when nothing changed. */
function diffSegment(diff: CountDiff, noun: string): string | null {
  if (diff.added === 0 && diff.removed === 0) return null;
  const parts: string[] = [];
  if (diff.added > 0) parts.push(`+${diff.added}`);
  if (diff.removed > 0) parts.push(`-${diff.removed}`);
  return `${parts.join("/")} ${noun}`;
}

/**
 * Change report vs the previous mirror snapshot: how many Songs/Albums the
 * refresh added or removed. Counts only — the mirror stays the single source
 * of truth; this is a convenience line, never a persisted state.
 */
function changeSuffix(store: Store, before: { songs: string[]; albums: string[] }): string {
  const after = store.cids();
  const segments = [
    diffSegment(countDiff(before.songs, after.songs), "songs"),
    diffSegment(countDiff(before.albums, after.albums), "albums"),
  ].filter((segment): segment is string => segment !== null);
  return segments.length === 0 ? "" : ` · ${segments.join(" · ")}`;
}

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
  // Snapshot the old mirror before the refresh replaces it (ADR-0002).
  const before = store.cids();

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
  spinner.stop(
    `Sync complete · ${songsTotal} songs · ${albumsTotal} albums · ${elapsed}s${changeSuffix(store, before)}`,
  );
}
