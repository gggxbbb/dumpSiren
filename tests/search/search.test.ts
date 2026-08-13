import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../../src/store/db.js";
import type { AlbumDetail, Snapshot, SongDetail, Store } from "../../src/types.js";

// Fixture design notes:
// - "大决战" appears inside two Song names: "大决战终章" (5 chars, tight match)
//   and "毛茸茸大决战！" (7 chars, looser match) → shorter doc must rank first.
// - "Fluffy" appears only in the Album name "Fluffy OST".
// - "Obadiah" appears only in an artist name.
// - "solo" song has no Album → albumName is null.

const songTight: SongDetail = {
  cid: "100",
  name: "大决战终章",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/20260809/s100.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
};

const songLoose: SongDetail = {
  cid: "101",
  name: "毛茸茸大决战！",
  albumCid: "A1",
  artists: ["塞壬唱片-MSR", "Obadiah Brown-Beach"],
  sourceUrl: "https://cdn.example.com/20260809/s101.wav",
  lyricUrl: "https://cdn.example.com/20260809/s101.lrc",
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
};

const songAlbumOnly: SongDetail = {
  cid: "102",
  name: "Sparkling Justice",
  albumCid: "A1",
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/20260809/s102.wav",
  lyricUrl: null,
  mvUrl: "https://cdn.example.com/20260809/s102.mp4",
  mvCoverUrl: "https://cdn.example.com/20260809/s102.jpg",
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
    { cid: "101", name: "毛茸茸大决战！", artists: ["塞壬唱片-MSR", "Obadiah Brown-Beach"] },
    { cid: "102", name: "Sparkling Justice", artists: ["MSR"] },
  ],
};

const fixture: Snapshot = {
  songs: [songTight, songLoose, songAlbumOnly],
  albums: [album1],
};

describe("searchCmd", () => {
  let dir: string;
  let store: Store;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-search-"));
    store = openStore(join(dir, "siren.db"));
    store.replaceAll(fixture);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("matches a CJK substring inside a Song name (trigram, not whole-token)", () => {
    const hits = store.search("大决战", 10);
    const names = hits.map((h) => h.name);
    expect(names).toContain("毛茸茸大决战！");
    expect(names).toContain("大决战终章");
  });

  it("ranks the tighter match first", () => {
    const hits = store.search("大决战", 10);
    expect(hits.map((h) => h.cid)).toEqual(["100", "101"]);
    expect(hits[0]!.rank).toBeLessThan(hits[1]!.rank);
  });

  it("matches against Album name, not just Song name", () => {
    const hits = store.search("Fluffy", 10);
    expect(hits.map((h) => h.cid).sort()).toEqual(["101", "102"]);
    for (const hit of hits) expect(hit.albumName).toBe("Fluffy OST");
  });

  it("matches against artists", () => {
    const hits = store.search("Obadiah", 10);
    expect(hits.map((h) => h.cid)).toEqual(["101"]);
    expect(hits[0]!.artists).toContain("Obadiah Brown-Beach");
  });

  it("caps results at the limit", () => {
    const hits = store.search("大决战", 1);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.cid).toBe("100");
  });

  it("searchCount reports the total regardless of any limit", () => {
    expect(store.searchCount("大决战")).toBe(2);
    expect(store.searchCount("不存在的歌")).toBe(0);
    expect(store.searchCount("")).toBe(0);
    expect(store.searchCount("***")).toBe(0);
  });

  it("serializes hits as JSON that round-trips to the same data", () => {
    const hits = store.search("大决战", 10);
    expect(JSON.parse(JSON.stringify(hits))).toEqual(hits);
  });
});
