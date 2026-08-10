import { pooled } from "../lib/pooled.js";
import type { SirenApi, Store, SyncProgress } from "../types.js";

const CONCURRENCY_LIMIT = 8;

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
