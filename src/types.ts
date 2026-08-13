/**
 * Frozen cross-module contracts for dumpSiren.
 *
 * Vocabulary follows CONTEXT.md: CID, Song, Album, Target.
 * Every module depends on these types; change them only deliberately.
 */

/** A Song as returned by the list endpoint. `cid` is the canonical handle. */
export interface SongSummary {
  cid: string;
  name: string;
  albumCid: string | null;
  artists: string[];
}

/** A Song with its detail fields — `sourceUrl` and `sizeBytes` only exist at this level. */
export interface SongDetail extends SongSummary {
  sourceUrl: string | null;
  lyricUrl: string | null;
  mvUrl: string | null;
  mvCoverUrl: string | null;
  /**
   * Remote audio payload length in bytes, HEAD-probed during sync. null when
   * the CDN didn't answer or the Song has no audio — size estimates built
   * from it are best-effort.
   */
  sizeBytes: number | null;
}

/** An Album as returned by the list endpoint. */
export interface AlbumSummary {
  cid: string;
  name: string;
  coverUrl: string;
  artists: string[];
}

export interface AlbumTrack {
  cid: string;
  name: string;
  artists: string[];
}

/** An Album with its detail fields, including the ordered track list. */
export interface AlbumDetail extends AlbumSummary {
  intro: string;
  belong: string;
  coverDeUrl: string;
  songs: AlbumTrack[];
}

/**
 * SDK-style client over the SIREN API (mocking seam: system boundary).
 * Each operation is independently mockable; implementations live in src/siren/api.ts.
 */
export interface SirenApi {
  listSongs(): Promise<SongSummary[]>;
  getSong(cid: string): Promise<SongDetail>;
  listAlbums(): Promise<AlbumSummary[]>;
  getAlbumDetail(cid: string): Promise<AlbumDetail>;
  /**
   * HEAD-probe a remote audio URL (SIREN CDN) for its payload length.
   * Best-effort: null on any failure or absent Content-Length, never throws.
   */
  probeAudioSize(url: string): Promise<number | null>;
}

/** A complete mirror of SIREN state, written atomically by sync (ADR-0002). */
export interface Snapshot {
  songs: SongDetail[];
  albums: AlbumDetail[];
}

/** One row of the flat library view consumed by search, download, dump, serve. */
export interface LibraryRow {
  cid: string;
  name: string;
  artists: string[];
  albumCid: string | null;
  albumName: string | null;
  trackNumber: number | null;
  sourceUrl: string | null;
  lyricUrl: string | null;
  hasMv: boolean;
  /** Remote audio payload length in bytes (HEAD-probed at sync); null when unknown. */
  sizeBytes: number | null;
}

/** A ranked FTS hit — same shape as a library row plus its relevance score. */
export interface SearchHit extends LibraryRow {
  rank: number;
}

/** Progress reported by sync; the web console forwards this over SSE. */
export interface SyncProgress {
  phase: "songs" | "albums";
  fetched: number;
  total: number;
}

/** A name match used by Target resolution. */
export interface NameMatch {
  kind: "song" | "album";
  cid: string;
  name: string;
}

/** An Album as stored locally, with ordered track numbers. */
export interface StoredAlbum {
  cid: string;
  name: string;
  artists: string[];
  coverUrl: string;
  coverDeUrl: string;
  intro: string;
  belong: string;
  tracks: { cid: string; trackNumber: number }[];
}

/**
 * The local SQLite store (ADR-0001). The only module that speaks SQL.
 * Implemented by src/store/db.ts; tests use a real temporary database.
 */
export interface Store {
  /** Atomically replace all mirrored content (full refresh, ADR-0002). */
  replaceAll(snapshot: Snapshot): void;
  /** All stored Song and Album CIDs — cheap diff input for sync's change report. */
  cids(): { songs: string[]; albums: string[] };
  getSong(cid: string): LibraryRow | null;
  getAlbum(cid: string): StoredAlbum | null;
  /** FTS5 trigram search over Song name, artists, and Album name. */
  search(query: string, limit: number): SearchHit[];
  /** Total matches for the same query without a limit — for "shown of total" display. */
  searchCount(query: string): number;
  /**
   * Name matching for Target resolution.
   * mode "glob" treats `*`/`?` as wildcards; mode "substring" is a plain
   * case-insensitive containment match. scope constrains the search space.
   */
  matchNames(options: {
    pattern: string;
    mode: "glob" | "substring";
    scope: "songs" | "albums" | "both";
  }): NameMatch[];
  /** The flat library view, optionally restricted to one Album. */
  library(albumCid?: string): LibraryRow[];
  close(): void;
}
