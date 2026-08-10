import type { SearchHit, Store } from "../types.js";

/**
 * Run an FTS search against the local mirror. Pure delegation to the Store —
 * ranking and multi-field matching (Song name, artists, Album name) are the
 * Store's contract.
 */
export function runSearch(store: Store, query: string, opts: { limit: number }): SearchHit[] {
  return store.search(query, opts.limit);
}

/**
 * Render hits as an aligned plain-text table: CID / Name / Artists / Album.
 * Artists are joined with ", "; a hit with no Album shows "-".
 * Padding uses string length — CJK glyphs render double-width, so alignment
 * is approximate for CJK content (accepted trade-off; no wcwidth dependency).
 */
export function formatSearchTable(hits: readonly SearchHit[]): string {
  const rows = [
    { cid: "CID", name: "Name", artists: "Artists", album: "Album" },
    ...hits.map((hit) => ({
      cid: hit.cid,
      name: hit.name,
      artists: hit.artists.join(", "),
      album: hit.albumName ?? "-",
    })),
  ];
  const cidWidth = Math.max(...rows.map((r) => r.cid.length));
  const nameWidth = Math.max(...rows.map((r) => r.name.length));
  const artistsWidth = Math.max(...rows.map((r) => r.artists.length));
  return rows
    .map(
      (r) =>
        `${r.cid.padEnd(cidWidth)}  ${r.name.padEnd(nameWidth)}  ${r.artists.padEnd(artistsWidth)}  ${r.album}`,
    )
    .join("\n");
}
