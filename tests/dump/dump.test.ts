import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../../src/store/db.js";
import { dumpLibrary, renderDump } from "../../src/dump/dump.js";
import type { AlbumDetail, LibraryRow, Snapshot, SongDetail, Store } from "../../src/types.js";

// Hand-written fixture rows covering the escaping cases:
// comma + double quote in a name, ampersand + `<` in an album name,
// CJK characters, null album fields, and a two-artist array.
const rows: LibraryRow[] = [
  {
    cid: "100",
    name: 'He said, "Hi"',
    artists: ["MSR", "塞壬唱片"],
    albumCid: "A1",
    albumName: "Rock & <Roll>",
    trackNumber: 3,
    sourceUrl: "https://cdn.example.com/s100.wav",
    lyricUrl: null,
    hasMv: true,
    sizeBytes: null,
  },
  {
    cid: "101",
    name: "毛茸茸大决战！",
    artists: ["MSR"],
    albumCid: null,
    albumName: null,
    trackNumber: null,
    sourceUrl: null,
    lyricUrl: "https://cdn.example.com/s101.lrc",
    hasMv: false,
    sizeBytes: null,
  },
];

describe("renderDump", () => {
  it("renders JSON as the pretty-printed row array", () => {
    const out = renderDump(rows, "json");
    expect(JSON.parse(out)).toEqual(rows);
    expect(out).toBe(JSON.stringify(rows, null, 2));
  });

  it("renders CSV with RFC-4180 quoting", () => {
    const out = renderDump(rows, "csv");
    expect(out).toBe(
      "cid,name,artists,albumCid,albumName,trackNumber,sourceUrl,lyricUrl,hasMv\n" +
        '100,"He said, ""Hi""",MSR;塞壬唱片,A1,Rock & <Roll>,3,https://cdn.example.com/s100.wav,,true\n' +
        "101,毛茸茸大决战！,MSR,,,,,https://cdn.example.com/s101.lrc,false\n",
    );
  });

  it("renders XML with escaping and pretty indentation", () => {
    const out = renderDump(rows, "xml");
    expect(out).toContain("Rock &amp; &lt;Roll&gt;");
    expect(out).toContain("He said, &quot;Hi&quot;");
    expect(out).toBe(
      "<songs>\n" +
        "  <song>\n" +
        "    <cid>100</cid>\n" +
        "    <name>He said, &quot;Hi&quot;</name>\n" +
        "    <artist>MSR</artist>\n" +
        "    <artist>塞壬唱片</artist>\n" +
        "    <albumCid>A1</albumCid>\n" +
        "    <albumName>Rock &amp; &lt;Roll&gt;</albumName>\n" +
        "    <trackNumber>3</trackNumber>\n" +
        "    <sourceUrl>https://cdn.example.com/s100.wav</sourceUrl>\n" +
        "    <lyricUrl></lyricUrl>\n" +
        "    <hasMv>true</hasMv>\n" +
        "  </song>\n" +
        "  <song>\n" +
        "    <cid>101</cid>\n" +
        "    <name>毛茸茸大决战！</name>\n" +
        "    <artist>MSR</artist>\n" +
        "    <albumCid></albumCid>\n" +
        "    <albumName></albumName>\n" +
        "    <trackNumber></trackNumber>\n" +
        "    <sourceUrl></sourceUrl>\n" +
        "    <lyricUrl>https://cdn.example.com/s101.lrc</lyricUrl>\n" +
        "    <hasMv>false</hasMv>\n" +
        "  </song>\n" +
        "</songs>\n",
    );
  });
});

describe("dumpLibrary", () => {
  let dir: string;
  let store: Store;

  const songA: SongDetail = {
    cid: "200",
    name: "Alpha Song",
    albumCid: "A1",
    artists: ["MSR"],
    sourceUrl: "https://cdn.example.com/s200.wav",
    lyricUrl: null,
    mvUrl: null,
    mvCoverUrl: null,
    sizeBytes: null,
  };
  const songB: SongDetail = {
    cid: "201",
    name: "Beta Song",
    albumCid: "A2",
    artists: ["MSR"],
    sourceUrl: null,
    lyricUrl: null,
    mvUrl: null,
    mvCoverUrl: null,
    sizeBytes: null,
  };
  const albumA: AlbumDetail = {
    cid: "A1",
    name: "Alpha Album",
    artists: ["MSR"],
    coverUrl: "https://cdn.example.com/a1.png",
    coverDeUrl: "https://cdn.example.com/a1_de.png",
    intro: "intro",
    belong: "Arknights",
    songs: [{ cid: "200", name: "Alpha Song", artists: ["MSR"] }],
  };
  const albumB: AlbumDetail = {
    cid: "A2",
    name: "Beta Album",
    artists: ["MSR"],
    coverUrl: "https://cdn.example.com/a2.png",
    coverDeUrl: "https://cdn.example.com/a2_de.png",
    intro: "intro",
    belong: "Arknights",
    songs: [{ cid: "201", name: "Beta Song", artists: ["MSR"] }],
  };
  const snapshot: Snapshot = { songs: [songA, songB], albums: [albumA, albumB] };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-dump-"));
    store = openStore(join(dir, "siren.db"));
    store.replaceAll(snapshot);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("dumps only the requested album's rows when albumCid is given", () => {
    const out = dumpLibrary(store, { format: "json", albumCid: "A2" });
    const parsed = JSON.parse(out) as LibraryRow[];
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      cid: "201",
      name: "Beta Song",
      albumCid: "A2",
      albumName: "Beta Album",
      trackNumber: 1,
    });
  });

  it("dumps the whole library without an albumCid", () => {
    const out = dumpLibrary(store, { format: "json" });
    const parsed = JSON.parse(out) as LibraryRow[];
    expect(parsed.map((r) => r.cid).sort()).toEqual(["200", "201"]);
  });
});
