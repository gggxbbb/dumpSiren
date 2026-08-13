import Database from "better-sqlite3";
import type {
  LibraryRow,
  NameMatch,
  SearchHit,
  Snapshot,
  Store,
  StoredAlbum,
} from "../types.js";

/**
 * Local mirror schema (ADR-0001). `songs_fts` uses the trigram tokenizer so
 * CJK substrings match; it is rebuilt from scratch inside the replaceAll
 * transaction (ADR-0002), so no external-content triggers are needed.
 */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS songs (
  cid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  albumCid TEXT,
  artists TEXT NOT NULL,
  sourceUrl TEXT,
  lyricUrl TEXT,
  mvUrl TEXT,
  mvCoverUrl TEXT,
  sizeBytes INTEGER
);
CREATE TABLE IF NOT EXISTS albums (
  cid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  artists TEXT NOT NULL,
  coverUrl TEXT NOT NULL,
  coverDeUrl TEXT NOT NULL,
  intro TEXT NOT NULL,
  belong TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS album_tracks (
  albumCid TEXT NOT NULL,
  trackNumber INTEGER NOT NULL,
  songCid TEXT NOT NULL,
  PRIMARY KEY (albumCid, trackNumber)
);
CREATE VIRTUAL TABLE IF NOT EXISTS songs_fts USING fts5(
  name, artists, albumName, cid UNINDEXED, tokenize='trigram'
);
`;

// The flat library view: every Song with its Album expanded and track number.
const LIBRARY_SELECT = `
SELECT s.cid, s.name, s.artists, s.albumCid,
       a.name AS albumName,
       t.trackNumber,
       s.sourceUrl, s.lyricUrl, s.mvUrl,
       s.sizeBytes
FROM songs s
LEFT JOIN albums a ON a.cid = s.albumCid
LEFT JOIN album_tracks t ON t.albumCid = s.albumCid AND t.songCid = s.cid
`;

interface LibraryQueryRow {
  cid: string;
  name: string;
  artists: string;
  albumCid: string | null;
  albumName: string | null;
  trackNumber: number | null;
  sourceUrl: string | null;
  lyricUrl: string | null;
  mvUrl: string | null;
  sizeBytes: number | null;
}

interface AlbumQueryRow {
  cid: string;
  name: string;
  artists: string;
  coverUrl: string;
  coverDeUrl: string;
  intro: string;
  belong: string;
}

function toLibraryRow(row: LibraryQueryRow): LibraryRow {
  return {
    cid: row.cid,
    name: row.name,
    artists: JSON.parse(row.artists) as string[],
    albumCid: row.albumCid,
    albumName: row.albumName,
    trackNumber: row.trackNumber,
    sourceUrl: row.sourceUrl,
    lyricUrl: row.lyricUrl,
    hasMv: row.mvUrl !== null,
    sizeBytes: row.sizeBytes,
  };
}

/**
 * Quote each whitespace-separated token as an FTS5 phrase so arbitrary user
 * text (quotes, operators, wildcards) can never break MATCH syntax.
 */
function toMatchQuery(query: string): string {
  return query
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(" ");
}

/** Escape LIKE metacharacters so the pattern is matched literally. */
function toLikePattern(pattern: string): string {
  return `%${pattern.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Open (creating if needed) the local mirror store at `path`. */
export function openStore(path: string): Store {
  const db = new Database(path);
  db.exec(SCHEMA);
  // Migration for mirrors created before sizeBytes existed (ADR-0001 schema):
  // a missing column would make insertSong fail on the next sync.
  const songColumns = db.prepare(`PRAGMA table_info(songs)`).all() as { name: string }[];
  if (!songColumns.some((column) => column.name === "sizeBytes")) {
    db.exec(`ALTER TABLE songs ADD COLUMN sizeBytes INTEGER`);
  }

  const insertSong = db.prepare(
    `INSERT INTO songs (cid, name, albumCid, artists, sourceUrl, lyricUrl, mvUrl, mvCoverUrl, sizeBytes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertAlbum = db.prepare(
    `INSERT INTO albums (cid, name, artists, coverUrl, coverDeUrl, intro, belong)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertTrack = db.prepare(
    `INSERT INTO album_tracks (albumCid, trackNumber, songCid) VALUES (?, ?, ?)`,
  );
  const insertFts = db.prepare(
    `INSERT INTO songs_fts (name, artists, albumName, cid) VALUES (?, ?, ?, ?)`,
  );

  const replaceAllTx = db.transaction((snapshot: Snapshot): void => {
    db.exec(
      `DELETE FROM songs_fts; DELETE FROM album_tracks; DELETE FROM songs; DELETE FROM albums;`,
    );
    const albumNameByCid = new Map(snapshot.albums.map((a) => [a.cid, a.name]));
    for (const album of snapshot.albums) {
      insertAlbum.run(
        album.cid,
        album.name,
        JSON.stringify(album.artists),
        album.coverUrl,
        album.coverDeUrl,
        album.intro,
        album.belong,
      );
      album.songs.forEach((track, index) => {
        insertTrack.run(album.cid, index + 1, track.cid);
      });
    }
    for (const song of snapshot.songs) {
      insertSong.run(
        song.cid,
        song.name,
        song.albumCid,
        JSON.stringify(song.artists),
        song.sourceUrl,
        song.lyricUrl,
        song.mvUrl,
        song.mvCoverUrl,
        song.sizeBytes,
      );
      insertFts.run(
        song.name,
        song.artists.join(" "),
        song.albumCid === null ? "" : (albumNameByCid.get(song.albumCid) ?? ""),
        song.cid,
      );
    }
  });

  return {
    replaceAll(snapshot: Snapshot): void {
      replaceAllTx(snapshot);
    },

    cids(): { songs: string[]; albums: string[] } {
      const songs = (db.prepare(`SELECT cid FROM songs`).all() as { cid: string }[]).map(
        (row) => row.cid,
      );
      const albums = (db.prepare(`SELECT cid FROM albums`).all() as { cid: string }[]).map(
        (row) => row.cid,
      );
      return { songs, albums };
    },

    getSong(cid: string): LibraryRow | null {
      const row = db
        .prepare(`${LIBRARY_SELECT} WHERE s.cid = ?`)
        .get(cid) as LibraryQueryRow | undefined;
      return row === undefined ? null : toLibraryRow(row);
    },

    getAlbum(cid: string): StoredAlbum | null {
      const row = db.prepare(`SELECT * FROM albums WHERE cid = ?`).get(cid) as
        | AlbumQueryRow
        | undefined;
      if (row === undefined) return null;
      const tracks = db
        .prepare(
          `SELECT songCid AS cid, trackNumber FROM album_tracks
           WHERE albumCid = ? ORDER BY trackNumber`,
        )
        .all(cid) as { cid: string; trackNumber: number }[];
      return {
        cid: row.cid,
        name: row.name,
        artists: JSON.parse(row.artists) as string[],
        coverUrl: row.coverUrl,
        coverDeUrl: row.coverDeUrl,
        intro: row.intro,
        belong: row.belong,
        tracks,
      };
    },

    search(query: string, limit: number): SearchHit[] {
      const match = toMatchQuery(query);
      if (match === "") return [];
      const rows = db
        .prepare(
          `SELECT s.cid, s.name, s.artists, s.albumCid,
                  a.name AS albumName,
                  t.trackNumber,
                  s.sourceUrl, s.lyricUrl, s.mvUrl, s.sizeBytes,
                  bm25(songs_fts) AS rank
           FROM songs_fts
           JOIN songs s ON s.cid = songs_fts.cid
           LEFT JOIN albums a ON a.cid = s.albumCid
           LEFT JOIN album_tracks t ON t.albumCid = s.albumCid AND t.songCid = s.cid
           WHERE songs_fts MATCH ?
           ORDER BY rank
           LIMIT ?`,
        )
        .all(match, limit) as (LibraryQueryRow & { rank: number })[];
      return rows.map((row) => ({ ...toLibraryRow(row), rank: row.rank }));
    },

    searchCount(query: string): number {
      const match = toMatchQuery(query);
      if (match === "") return 0;
      const row = db
        .prepare(`SELECT COUNT(*) AS n FROM songs_fts WHERE songs_fts MATCH ?`)
        .get(match) as { n: number };
      return row.n;
    },

    matchNames(options: {
      pattern: string;
      mode: "glob" | "substring";
      scope: "songs" | "albums" | "both";
    }): NameMatch[] {
      const { pattern, mode, scope } = options;
      const matches: NameMatch[] = [];
      if (scope !== "albums") {
        const rows = (
          mode === "glob"
            ? db.prepare(`SELECT cid, name FROM songs WHERE name GLOB ? ORDER BY name`).all(pattern)
            : db
                .prepare(`SELECT cid, name FROM songs WHERE name LIKE ? ESCAPE '\\' ORDER BY name`)
                .all(toLikePattern(pattern))
        ) as { cid: string; name: string }[];
        for (const row of rows) matches.push({ kind: "song", cid: row.cid, name: row.name });
      }
      if (scope !== "songs") {
        const rows = (
          mode === "glob"
            ? db.prepare(`SELECT cid, name FROM albums WHERE name GLOB ? ORDER BY name`).all(pattern)
            : db
                .prepare(`SELECT cid, name FROM albums WHERE name LIKE ? ESCAPE '\\' ORDER BY name`)
                .all(toLikePattern(pattern))
        ) as { cid: string; name: string }[];
        for (const row of rows) matches.push({ kind: "album", cid: row.cid, name: row.name });
      }
      return matches;
    },

    library(albumCid?: string): LibraryRow[] {
      const rows = (
        albumCid === undefined
          ? db
              .prepare(
                `${LIBRARY_SELECT}
                 ORDER BY s.albumCid IS NULL, s.albumCid, t.trackNumber, s.name`,
              )
              .all()
          : db
              .prepare(
                `${LIBRARY_SELECT} WHERE s.albumCid = ?
                 ORDER BY t.trackNumber, s.name`,
              )
              .all(albumCid)
      ) as LibraryQueryRow[];
      return rows.map(toLibraryRow);
    },

    close(): void {
      db.close();
    },
  };
}
