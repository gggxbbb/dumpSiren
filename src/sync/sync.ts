import type { SirenApi, Store, SyncProgress } from "../types.js";

const CONCURRENCY_LIMIT = 8;

/**
 * Hand-rolled concurrency pool: at most `limit` workers pull items in order;
 * `onEach` fires after every completed item. Rejects on the first failure
 * (ADR-0002: a partial snapshot must never be written).
 */
async function pooled<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
  onEach: () => void,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function runner(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]!);
      onEach();
    }
  }
  const runners: Promise<void>[] = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) runners.push(runner());
  await Promise.all(runners);
  return results;
}

/**
 * Full-refresh sync (ADR-0002): fetch both lists, then every Song and Album
 * detail through an 8-wide pool, then atomically replace the store contents.
 */
export async function runSync(
  api: SirenApi,
  store: Store,
  onProgress?: (progress: SyncProgress) => void,
): Promise<void> {
  const [songList, albumList] = await Promise.all([api.listSongs(), api.listAlbums()]);

  let fetchedSongs = 0;
  const songs = await pooled(
    songList,
    CONCURRENCY_LIMIT,
    (summary) => api.getSong(summary.cid),
    () => {
      fetchedSongs += 1;
      onProgress?.({ phase: "songs", fetched: fetchedSongs, total: songList.length });
    },
  );

  let fetchedAlbums = 0;
  const albums = await pooled(
    albumList,
    CONCURRENCY_LIMIT,
    (summary) => api.getAlbumDetail(summary.cid),
    () => {
      fetchedAlbums += 1;
      onProgress?.({ phase: "albums", fetched: fetchedAlbums, total: albumList.length });
    },
  );

  store.replaceAll({ songs, albums });
}
