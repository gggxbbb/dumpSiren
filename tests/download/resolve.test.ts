import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../../src/store/db.js";
import { resolveTargets } from "../../src/download/resolve.js";
import type { AlbumDetail, Snapshot, SongDetail, Store } from "../../src/types.js";

const song1: SongDetail = {
  cid: "100",
  name: "毛茸茸大决战！",
  albumCid: "A1",
  artists: ["塞壬唱片-MSR"],
  sourceUrl: "https://cdn.example.com/s100.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
  };

const song2: SongDetail = {
  cid: "101",
  name: "Sparkling Justice",
  albumCid: "A1",
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/s101.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
  };

const song3: SongDetail = {
  cid: "102",
  name: "Lone Sparkling Trail",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/s102.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
  };

const album1: AlbumDetail = {
  cid: "A1",
  name: "Sparkling OST",
  artists: ["MSR"],
  coverUrl: "https://cdn.example.com/a1.png",
  coverDeUrl: "https://cdn.example.com/a1_de.png",
  intro: "intro",
  belong: "Arknights",
  songs: [
    { cid: "100", name: "毛茸茸大决战！", artists: ["塞壬唱片-MSR"] },
    { cid: "101", name: "Sparkling Justice", artists: ["MSR"] },
  ],
};

// A2 references a song (999) that is not in the mirror — must be skipped silently.
const album2: AlbumDetail = {
  cid: "A2",
  name: "Ghost Album",
  artists: ["MSR"],
  coverUrl: "https://cdn.example.com/a2.png",
  coverDeUrl: "https://cdn.example.com/a2_de.png",
  intro: "intro",
  belong: "Arknights",
  songs: [
    { cid: "999", name: "Missing", artists: ["MSR"] },
    { cid: "102", name: "Lone Sparkling Trail", artists: ["MSR"] },
  ],
};

// A3's only track is absent from the mirror — expansion legitimately yields zero songs.
const album3: AlbumDetail = {
  cid: "A3",
  name: "Empty Album",
  artists: ["MSR"],
  coverUrl: "https://cdn.example.com/a3.png",
  coverDeUrl: "https://cdn.example.com/a3_de.png",
  intro: "intro",
  belong: "Arknights",
  songs: [{ cid: "998", name: "Missing", artists: ["MSR"] }],
};

const snapshot: Snapshot = { songs: [song1, song2, song3], albums: [album1, album2, album3] };

describe("resolveTargets", () => {
  let dir: string;
  let store: Store;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-resolve-"));
    store = openStore(join(dir, "test.db"));
    store.replaceAll(snapshot);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("resolves an exact song CID", () => {
    const plan = resolveTargets(store, ["101"]);
    expect(plan.errors).toEqual([]);
    expect(plan.songs.map((s) => s.cid)).toEqual(["101"]);
  });

  it("expands an exact album CID to ordered tracks", () => {
    const plan = resolveTargets(store, ["A1"]);
    expect(plan.errors).toEqual([]);
    expect(plan.songs.map((s) => s.cid)).toEqual(["100", "101"]);
    expect(plan.songs.map((s) => s.trackNumber)).toEqual([1, 2]);
  });

  it("glob with * hits songs and albums, expanding album hits", () => {
    const plan = resolveTargets(store, ["Sparkling*"]);
    expect(plan.errors).toEqual([]);
    // song "Sparkling Justice", album "Sparkling OST" (expands to 100, 101),
    // song "Lone Sparkling Trail" does not match prefix glob.
    expect(plan.songs.map((s) => s.cid)).toEqual(["101", "100"]);
  });

  it("falls back to fuzzy substring for plain targets", () => {
    const plan = resolveTargets(store, ["lone sparkling"]);
    expect(plan.errors).toEqual([]);
    expect(plan.songs.map((s) => s.cid)).toEqual(["102"]);
  });

  it("dedupes when two targets hit the same song, preserving first-seen order", () => {
    const plan = resolveTargets(store, ["101", "A1"]);
    expect(plan.errors).toEqual([]);
    expect(plan.songs.map((s) => s.cid)).toEqual(["101", "100"]);
  });

  it("zero-match target errors without aborting other targets", () => {
    const plan = resolveTargets(store, ["no-such-thing", "101"]);
    expect(plan.songs.map((s) => s.cid)).toEqual(["101"]);
    expect(plan.errors).toEqual([
      { target: "no-such-thing", message: "Unable to locate target 'no-such-thing'" },
    ]);
  });

  it("scope 'albums' excludes song name matches", () => {
    const plan = resolveTargets(store, ["Sparkling*"], { scope: "albums" });
    expect(plan.errors).toEqual([]);
    // only the album matches; expands to its tracks
    expect(plan.songs.map((s) => s.cid)).toEqual(["100", "101"]);
  });

  it("scope 'songs' excludes album name matches", () => {
    const plan = resolveTargets(store, ["Sparkling*"], { scope: "songs" });
    expect(plan.errors).toEqual([]);
    expect(plan.songs.map((s) => s.cid)).toEqual(["101"]);
  });

  it("skips album tracks missing from the mirror silently", () => {
    const plan = resolveTargets(store, ["A2"]);
    expect(plan.errors).toEqual([]);
    expect(plan.songs.map((s) => s.cid)).toEqual(["102"]);
  });

  it("an album CID whose tracks are all missing is a hit with an empty expansion — no false zero-match error", () => {
    const plan = resolveTargets(store, ["A3"]);
    expect(plan.errors).toEqual([]);
    expect(plan.songs).toEqual([]);
  });
});
