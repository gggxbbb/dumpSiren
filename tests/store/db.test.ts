import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../../src/store/db.js";
import type { AlbumDetail, Snapshot, SongDetail, Store } from "../../src/types.js";

const song1: SongDetail = {
  cid: "100",
  name: "毛茸茸大决战！",
  albumCid: "A1",
  artists: ["塞壬唱片-MSR", "Obadiah Brown-Beach"],
  sourceUrl: "https://cdn.example.com/20260809/s100.wav",
  lyricUrl: "https://cdn.example.com/20260809/s100.lrc",
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: 1_048_576,
};

const song2: SongDetail = {
  cid: "101",
  name: "Sparkling Justice",
  albumCid: "A1",
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/20260809/s101.wav",
  lyricUrl: null,
  mvUrl: "https://cdn.example.com/20260809/s101.mp4",
  mvCoverUrl: "https://cdn.example.com/20260809/s101.jpg",
  sizeBytes: null,
};

const song3: SongDetail = {
  cid: "102",
  name: "Lone Trail",
  albumCid: null,
  artists: ["塞壬唱片-MSR"],
  sourceUrl: "https://cdn.example.com/20260809/s102.wav",
  lyricUrl: "https://cdn.example.com/20260809/s102.lrc",
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: 512,
};

const song4: SongDetail = {
  cid: "103",
  name: "大决战终章",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/20260809/s103.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
};

const album1: AlbumDetail = {
  cid: "A1",
  name: "Fluffy OST",
  artists: ["MSR"],
  coverUrl: "https://cdn.example.com/a1.png",
  coverDeUrl: "https://cdn.example.com/a1_de.png",
  intro: "A fluffy album",
  belong: "Arknights",
  songs: [
    { cid: "100", name: "毛茸茸大决战！", artists: ["塞壬唱片-MSR", "Obadiah Brown-Beach"] },
    { cid: "101", name: "Sparkling Justice", artists: ["MSR"] },
  ],
};

const fullSnapshot: Snapshot = {
  songs: [song1, song2, song3, song4],
  albums: [album1],
};

describe("Store", () => {
  let dir: string;
  let store: Store;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-db-"));
    store = openStore(join(dir, "siren.db"));
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe("replaceAll round-trip", () => {
    it("migrates a pre-sizeBytes mirror by adding the column (ALTER TABLE)", () => {
      // Simulate a DB created before sizeBytes existed (ADR-0001 schema).
      const legacyPath = join(dir, "legacy.db");
      const raw = new Database(legacyPath);
      raw.exec(`CREATE TABLE songs (
        cid TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        albumCid TEXT,
        artists TEXT NOT NULL,
        sourceUrl TEXT,
        lyricUrl TEXT,
        mvUrl TEXT,
        mvCoverUrl TEXT
      )`);
      raw.close();

      const migrated = openStore(legacyPath);
      migrated.replaceAll({ songs: [{ ...song1, sizeBytes: 777 }], albums: [] });
      expect(migrated.getSong("100")?.sizeBytes).toBe(777);
      migrated.close();
    });

    it("stores Songs and Albums and reads them back", () => {
      store.replaceAll(fullSnapshot);

      const row = store.getSong("100");
      expect(row).toEqual({
        cid: "100",
        name: "毛茸茸大决战！",
        artists: ["塞壬唱片-MSR", "Obadiah Brown-Beach"],
        albumCid: "A1",
        albumName: "Fluffy OST",
        trackNumber: 1,
        sourceUrl: "https://cdn.example.com/20260809/s100.wav",
        lyricUrl: "https://cdn.example.com/20260809/s100.lrc",
        hasMv: false,
        sizeBytes: 1_048_576,
      });

      expect(store.getSong("101")).toMatchObject({ trackNumber: 2, hasMv: true });
      expect(store.getSong("102")).toMatchObject({
        albumCid: null,
        albumName: null,
        trackNumber: null,
      });
      expect(store.getSong("999")).toBeNull();
    });

    it("returns Albums with ordered track numbers", () => {
      store.replaceAll(fullSnapshot);

      const album = store.getAlbum("A1");
      expect(album).toEqual({
        cid: "A1",
        name: "Fluffy OST",
        artists: ["MSR"],
        coverUrl: "https://cdn.example.com/a1.png",
        coverDeUrl: "https://cdn.example.com/a1_de.png",
        intro: "A fluffy album",
        belong: "Arknights",
        tracks: [
          { cid: "100", trackNumber: 1 },
          { cid: "101", trackNumber: 2 },
        ],
      });
      expect(store.getAlbum("ZZZ")).toBeNull();
    });

    it("exposes the flat library view, optionally per Album", () => {
      store.replaceAll(fullSnapshot);

      expect(store.library().map((r) => r.cid).sort()).toEqual(["100", "101", "102", "103"]);
      expect(store.library("A1").map((r) => r.cid)).toEqual(["100", "101"]);
    });

    it("replaces stale rows on the next snapshot (ADR-0002)", () => {
      store.replaceAll(fullSnapshot);

      const changedSong2: SongDetail = {
        ...song2,
        name: "Sparkling Justice (Remaster)",
        sourceUrl: "https://cdn.example.com/20260901/rotated.wav",
      };
      store.replaceAll({ songs: [changedSong2], albums: [] });

      expect(store.library().map((r) => r.cid)).toEqual(["101"]);
      expect(store.getSong("100")).toBeNull();
      expect(store.getAlbum("A1")).toBeNull();

      const updated = store.getSong("101");
      expect(updated).toMatchObject({
        name: "Sparkling Justice (Remaster)",
        sourceUrl: "https://cdn.example.com/20260901/rotated.wav",
        albumCid: "A1",
        albumName: null, // album row itself was deleted upstream
        trackNumber: null,
      });
      expect(store.search("大决战", 10)).toEqual([]);
    });
  });

  describe("search (FTS5 trigram)", () => {
    beforeEach(() => {
      store.replaceAll(fullSnapshot);
    });

    it("matches CJK substrings inside Song names", () => {
      const hits = store.search("大决战", 10);
      expect(hits.map((h) => h.cid).sort()).toEqual(["100", "103"]);
      expect(hits[0]).toMatchObject({ name: expect.any(String), rank: expect.any(Number) });
      // ranked output must be ordered by relevance score
      for (let i = 1; i < hits.length; i++) {
        expect(hits[i]!.rank).toBeGreaterThanOrEqual(hits[i - 1]!.rank);
      }
    });

    it("matches artists and Album names case-insensitively", () => {
      expect(store.search("塞壬唱片", 10).map((h) => h.cid).sort()).toEqual(["100", "102"]);
      expect(store.search("fluffy", 10).map((h) => h.cid).sort()).toEqual(["100", "101"]);
      expect(store.search("sparkling", 10).map((h) => h.cid)).toEqual(["101"]);
    });

    it("carries the full library row on each hit", () => {
      const [hit] = store.search("大决战终章", 10);
      expect(hit).toMatchObject({
        cid: "103",
        name: "大决战终章",
        albumCid: null,
        albumName: null,
        sourceUrl: "https://cdn.example.com/20260809/s103.wav",
        hasMv: false,
      });
    });

    it("respects the limit and survives MATCH-breaking input", () => {
      expect(store.search("大决战", 1)).toHaveLength(1);
      // characters that are FTS5 MATCH syntax must not throw or match everything
      expect(() => store.search('" OR name MATCH ', 10)).not.toThrow();
      expect(store.search("***", 10)).toEqual([]);
      expect(store.search("", 10)).toEqual([]);
    });
  });

  describe("matchNames", () => {
    beforeEach(() => {
      store.replaceAll(fullSnapshot);
    });

    it("glob mode treats * and ? as wildcards", () => {
      expect(store.matchNames({ pattern: "毛茸茸*", mode: "glob", scope: "songs" })).toEqual([
        { kind: "song", cid: "100", name: "毛茸茸大决战！" },
      ]);
      expect(store.matchNames({ pattern: "Sparkling Justic?", mode: "glob", scope: "songs" })).toEqual([
        { kind: "song", cid: "101", name: "Sparkling Justice" },
      ]);
      expect(store.matchNames({ pattern: "Fluffy*", mode: "glob", scope: "albums" })).toEqual([
        { kind: "album", cid: "A1", name: "Fluffy OST" },
      ]);
      expect(store.matchNames({ pattern: "Nope*", mode: "glob", scope: "both" })).toEqual([]);
    });

    it("substring mode is a case-insensitive containment match", () => {
      expect(store.matchNames({ pattern: "sparkling", mode: "substring", scope: "songs" })).toEqual([
        { kind: "song", cid: "101", name: "Sparkling Justice" },
      ]);
      expect(
        store.matchNames({ pattern: "决战", mode: "substring", scope: "songs" }),
      ).toEqual([
        { kind: "song", cid: "103", name: "大决战终章" },
        { kind: "song", cid: "100", name: "毛茸茸大决战！" },
      ]);
    });

    it("scope constrains which kinds are returned", () => {
      const both = store.matchNames({ pattern: "fluffy", mode: "substring", scope: "both" });
      expect(both).toEqual([{ kind: "album", cid: "A1", name: "Fluffy OST" }]);
      expect(store.matchNames({ pattern: "fluffy", mode: "substring", scope: "songs" })).toEqual([]);
      expect(store.matchNames({ pattern: "fluffy", mode: "substring", scope: "albums" })).toEqual([
        { kind: "album", cid: "A1", name: "Fluffy OST" },
      ]);
      // an Album and a Song can both hit under scope "both"
      const mixed = store.matchNames({ pattern: "*OST*", mode: "glob", scope: "both" });
      expect(mixed).toEqual([{ kind: "album", cid: "A1", name: "Fluffy OST" }]);
    });

    it("substring mode treats LIKE metacharacters literally", () => {
      expect(store.matchNames({ pattern: "%", mode: "substring", scope: "both" })).toEqual([]);
      expect(store.matchNames({ pattern: "毛茸茸_决战", mode: "substring", scope: "songs" })).toEqual([]);
    });
  });
});
