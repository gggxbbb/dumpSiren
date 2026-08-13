import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSearch } from "../src/cli/commands/search.js";
import { createUI, type TerminalCaps } from "../src/cli/presentation/index.js";
import { openStore } from "../src/store/db.js";
import type { AlbumDetail, Snapshot, SongDetail, Store } from "../src/types.js";
import { MemoryStream } from "./presentation/helpers.js";

// Fixture mirrors tests/search/search.test.ts: "大决战" hits two Songs —
// "大决战终章" (cid 100, no Album) first, "毛茸茸大决战！" (cid 101, Album
// "Fluffy OST") second. Album names must NOT leak into the result table.

const songTight: SongDetail = {
  cid: "100",
  name: "大决战终章",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/20260809/s100.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: 4_194_304, // "4.0 MB"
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

// color on purpose: proves the stdout table stays ANSI-free even when the
// err-side decorations are colored (facade guarantees out purity).
const colorCaps: TerminalCaps = { interactive: true, prompts: true, color: true, unicode: true };

describe("runSearch", () => {
  let dir: string;
  let store: Store;
  let out: MemoryStream;
  let err: MemoryStream;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-cli-search-"));
    store = openStore(join(dir, "siren.db"));
    store.replaceAll(fixture);
    out = new MemoryStream();
    err = new MemoryStream();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("human mode: section + count on err, CID/TITLE/ARTIST/SIZE table on out, zero ANSI on out", async () => {
    const ui = createUI({ out, err, caps: colorCaps });
    await runSearch({ query: "大决战", json: false, limit: 10 }, store, ui);

    expect(out.text).toBe(out.stripped); // stdout is decoration-free
    expect(err.stripped).toContain("Search");
    expect(err.stripped).toContain(`"大决战"`);
    expect(err.stripped).toContain("2 results");

    const table = out.stripped;
    expect(table).toContain("CID");
    expect(table).toContain("TITLE");
    expect(table).toContain("ARTIST");
    expect(table).toContain("SIZE");
    // recorded size renders, unknown size degrades to an em dash
    expect(table).toContain("4.0 MB");
    expect(table).toContain("—");
    // Hits render in store rank order, with joined artists and CJK intact.
    expect(table.indexOf("100")).toBeLessThan(table.indexOf("101"));
    expect(table).toContain("大决战终章");
    expect(table).toContain("毛茸茸大决战！");
    expect(table).toContain("塞壬唱片-MSR, Obadiah Brown-Beach");
  });

  it("human mode: no Album column — a hit without an Album shows no placeholder", async () => {
    const ui = createUI({ out, err, caps: colorCaps });
    await runSearch({ query: "大决战", json: false, limit: 10 }, store, ui);

    const table = out.stripped;
    expect(table).not.toContain("ALBUM");
    expect(table).not.toContain("Fluffy OST"); // Album data never reaches this table
  });

  it("human mode: empty result warns with the query on err and writes nothing to out", async () => {
    const ui = createUI({ out, err, caps: colorCaps });
    await runSearch({ query: "不存在的歌", json: false, limit: 10 }, store, ui);

    expect(out.text).toBe("");
    expect(err.stripped).toContain(`No songs match "不存在的歌"`);
  });

  it("human mode: truncated by --limit shows 'shown of total' with a hint", async () => {
    const ui = createUI({ out, err, caps: colorCaps });
    await runSearch({ query: "大决战", json: false, limit: 1 }, store, ui);

    expect(err.stripped).toContain("1 of 2 results");
    expect(err.stripped).toContain("--limit");
    // Only the displayed hit reaches the table.
    expect(out.stripped).toContain("100");
    expect(out.stripped).not.toContain("101");
  });

  it("--json: stdout is byte-pure JSON of the hits, err stays silent", async () => {
    const ui = createUI({ out, err, caps: colorCaps });
    await runSearch({ query: "大决战", json: true, limit: 10 }, store, ui);

    expect(err.text).toBe("");
    expect(JSON.parse(out.text)).toEqual(store.search("大决战", 10));
  });

  it("--json: empty result is a bare empty array", async () => {
    const ui = createUI({ out, err, caps: colorCaps });
    await runSearch({ query: "不存在的歌", json: true, limit: 10 }, store, ui);

    expect(err.text).toBe("");
    expect(JSON.parse(out.text)).toEqual([]);
  });

  it("passes limit through to store.search unchanged", async () => {
    const ui = createUI({ out, err, caps: colorCaps });
    await runSearch({ query: "大决战", json: true, limit: 1 }, store, ui);

    const hits = JSON.parse(out.text) as { cid: string }[];
    expect(hits).toHaveLength(1);
    expect(hits[0]!.cid).toBe("100");
  });
});
