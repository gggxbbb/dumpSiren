import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMcpServer, type McpServerHandle } from "../../src/mcp/server.js";
import { openStore } from "../../src/store/db.js";
import { targetPath } from "../../src/download/downloader.js";
import type {
  AlbumDetail,
  SirenApi,
  Snapshot,
  SongDetail,
  Store,
} from "../../src/types.js";

const song1: SongDetail = {
  cid: "101",
  name: "Lone Trail",
  albumCid: "201",
  artists: ["MSR", "Adam Gubman"],
  sourceUrl: "https://cdn.example.com/audio/s101.wav",
  lyricUrl: "https://cdn.example.com/audio/s101.lrc",
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: 10,
};

const song2: SongDetail = {
  cid: "102",
  name: "Sparkling Justice",
  albumCid: "201",
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/audio/s102.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: 20,
};

const song3: SongDetail = {
  cid: "103",
  name: "Unmeasured",
  albumCid: null,
  artists: ["塞壬唱片"],
  sourceUrl: "https://cdn.example.com/audio/s103.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
};

const album1: AlbumDetail = {
  cid: "201",
  name: "Lone Trail OST",
  artists: ["MSR"],
  coverUrl: "https://cdn.example.com/covers/201.png",
  coverDeUrl: "https://cdn.example.com/covers/201_de.png",
  intro: "A lone trail.",
  belong: "Arknights",
  songs: [
    { cid: "101", name: "Lone Trail", artists: ["MSR", "Adam Gubman"] },
    { cid: "102", name: "Sparkling Justice", artists: ["MSR"] },
  ],
};

const fixture: Snapshot = { songs: [song1, song2, song3], albums: [album1] };

/** Scripted SirenApi serving the fixture (the existing network seam). */
function stubApi(dataset: Snapshot = fixture): SirenApi {
  return {
    listSongs: async () =>
      dataset.songs.map(({ cid, name, albumCid, artists }) => ({ cid, name, albumCid, artists })),
    listAlbums: async () =>
      dataset.albums.map(({ cid, name, coverUrl, artists }) => ({ cid, name, coverUrl, artists })),
    getSong: async (cid) => {
      const song = dataset.songs.find((s) => s.cid === cid);
      if (!song) throw new Error(`unknown song ${cid}`);
      return song;
    },
    getAlbumDetail: async (cid) => {
      const album = dataset.albums.find((a) => a.cid === cid);
      if (!album) throw new Error(`unknown album ${cid}`);
      return album;
    },
    probeAudioSize: async (url) => (url.endsWith(".wav") ? 5_000 : null),
  };
}

interface Fixture {
  client: Client;
  handle: McpServerHandle;
  dbPath: string;
  home: string;
}

interface SetupOptions {
  /** Populate the database with the fixture before the server starts. */
  populate?: boolean;
  api?: SirenApi;
  config?: { db?: string; dir?: string; ffmpeg?: string };
  fetchImpl?: typeof fetch;
}

async function setup(dir: string, opts: SetupOptions = {}): Promise<Fixture> {
  const dbPath = join(dir, "siren.db");
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  if (opts.populate) {
    const store: Store = openStore(dbPath);
    store.replaceAll(fixture);
    store.close();
  }
  const handle = createMcpServer({
    dbPath,
    home,
    config: opts.config ?? {},
    api: opts.api ?? stubApi(),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await handle.server.connect(serverTransport);
  const client = new Client({ name: "mcp-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return { client, handle, dbPath, home };
}

describe("dumpsiren MCP server", () => {
  let dir: string;
  const cleanups: (() => Promise<void>)[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-mcp-"));
  });

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  async function start(opts: SetupOptions = {}): Promise<Fixture> {
    const fx = await setup(dir, opts);
    cleanups.push(async () => {
      await fx.client.close();
      await fx.handle.close();
    });
    return fx;
  }

  it("lists exactly the 8 semantic tools", async () => {
    const { client } = await start({ populate: true });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "download",
      "get_album",
      "get_song",
      "library_status",
      "list_library",
      "search",
      "sync",
      "verify_files",
    ]);
  });

  it("search returns ranked hits and the total count, CJK included", async () => {
    const { client } = await start({ populate: true });
    const result = await client.callTool({ name: "search", arguments: { query: "Lone" } });
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      hits: { cid: string; name: string; rank: number }[];
      total: number;
    };
    expect(data.total).toBeGreaterThanOrEqual(2); // Song "Lone Trail" + Album "Lone Trail OST"
    expect(data.hits.some((h) => h.cid === "101")).toBe(true);

    // trigram FTS needs ≥3 chars; 塞壬唱 is a substring of the artist 塞壬唱片
    const cjk = await client.callTool({ name: "search", arguments: { query: "塞壬唱" } });
    const cjkData = cjk.structuredContent as { hits: { cid: string }[]; total: number };
    expect(cjkData.hits.map((h) => h.cid)).toContain("103");
  });

  it("search with no matches is an empty result, not an error", async () => {
    const { client } = await start({ populate: true });
    const result = await client.callTool({
      name: "search",
      arguments: { query: "zzz-no-such-song-zzz" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ hits: [], total: 0 });
  });

  it("search honors the limit and still reports the full total", async () => {
    const { client } = await start({ populate: true });
    const result = await client.callTool({
      name: "search",
      arguments: { query: "Lone", limit: 1 },
    });
    const data = result.structuredContent as { hits: unknown[]; total: number };
    expect(data.hits).toHaveLength(1);
    expect(data.total).toBeGreaterThanOrEqual(2);
  });

  it("get_song returns the Song detail; an unknown CID is a tool error", async () => {
    const { client } = await start({ populate: true });
    const result = await client.callTool({ name: "get_song", arguments: { cid: "101" } });
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      song: {
        cid: string;
        name: string;
        artists: string[];
        albumName: string | null;
        sourceUrl: string | null;
        sizeBytes: number | null;
      };
    };
    expect(data.song).toMatchObject({
      cid: "101",
      name: "Lone Trail",
      artists: ["MSR", "Adam Gubman"],
      albumName: "Lone Trail OST",
      sourceUrl: "https://cdn.example.com/audio/s101.wav",
      sizeBytes: 10,
    });

    const missing = await client.callTool({ name: "get_song", arguments: { cid: "999" } });
    expect(missing.isError).toBe(true);
    const text = (missing.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain("999");
  });

  it("get_album returns the Album with its ordered track list", async () => {
    const { client } = await start({ populate: true });
    const result = await client.callTool({ name: "get_album", arguments: { cid: "201" } });
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      album: { name: string; tracks: { cid: string; trackNumber: number }[] };
    };
    expect(data.album.name).toBe("Lone Trail OST");
    expect(data.album.tracks).toEqual([
      { cid: "101", trackNumber: 1 },
      { cid: "102", trackNumber: 2 },
    ]);

    const missing = await client.callTool({ name: "get_album", arguments: { cid: "999" } });
    expect(missing.isError).toBe(true);
  });

  it("list_library returns every Song, optionally restricted to one Album", async () => {
    const { client } = await start({ populate: true });
    const all = await client.callTool({ name: "list_library", arguments: {} });
    const allData = all.structuredContent as { songs: { cid: string }[] };
    expect(allData.songs.map((s) => s.cid).sort()).toEqual(["101", "102", "103"]);

    const filtered = await client.callTool({
      name: "list_library",
      arguments: { albumCid: "201" },
    });
    const filteredData = filtered.structuredContent as { songs: { cid: string }[] };
    expect(filteredData.songs.map((s) => s.cid)).toEqual(["101", "102"]);
  });

  it("library_status reports counts and bytes against the resolved directory", async () => {
    const { client, home } = await start({ populate: true });
    const libDir = join(home, "siren-library"); // default anchor
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(join(libDir, "_singles", "Unmeasured.wav"), "abcdef"); // 6 bytes

    const result = await client.callTool({ name: "library_status", arguments: {} });
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      dir: string;
      total: number;
      downloaded: number;
      toDownload: number;
      downloadedBytes: number;
      remainingBytes: number;
    };
    expect(data.dir).toBe(libDir);
    expect(data).toMatchObject({ total: 3, downloaded: 1, toDownload: 2, downloadedBytes: 6 });
    expect(data.remainingBytes).toBe(30); // song1 10 + song2 20 recorded sizes
  });

  it("verify_files reports ok / missing / mismatch / unverifiable", async () => {
    const { client, home } = await start({ populate: true });
    const libDir = join(home, "siren-library");
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    // song3 has no recorded size → unverifiable; songs 101/102 stay missing
    writeFileSync(join(libDir, "_singles", "Unmeasured.wav"), "abcdef");

    const result = await client.callTool({ name: "verify_files", arguments: {} });
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      total: number;
      ok: number;
      missing: { cid: string }[];
      mismatches: unknown[];
      unverified: number;
    };
    expect(data).toMatchObject({ total: 3, ok: 0, unverified: 1 });
    expect(data.missing.map((m) => m.cid).sort()).toEqual(["101", "102"]);
    expect(data.mismatches).toEqual([]);
  });

  it("read tools fail with call-sync-first guidance when the database is absent", async () => {
    const { client, dbPath } = await start(); // not populated
    expect(existsSync(dbPath)).toBe(false);
    for (const [name, args] of [
      ["search", { query: "x" }],
      ["get_song", { cid: "101" }],
      ["get_album", { cid: "201" }],
      ["list_library", {}],
      ["library_status", {}],
      ["verify_files", {}],
      ["download", { targets: ["101"] }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, `${name} should be a tool error`).toBe(true);
      const text = (result.content as { type: string; text: string }[])[0]!.text;
      expect(text).toMatch(/sync/i);
    }
  });

  it("sync creates the store and read tools work afterwards", async () => {
    const { client, dbPath } = await start(); // not populated
    const progress: { progress: number; total?: number }[] = [];
    const result = await client.callTool({ name: "sync", arguments: {} }, undefined, {
      onprogress: (p) => progress.push({ progress: p.progress, ...(p.total !== undefined ? { total: p.total } : {}) }),
    });
    expect(result.isError).toBeFalsy();
    expect(existsSync(dbPath)).toBe(true);
    const data = result.structuredContent as { songs: number; albums: number };
    expect(data).toEqual({ songs: 3, albums: 1 });
    // progress notifications were forwarded from runSync's onProgress
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.at(-1)).toEqual({ progress: 1, total: 1 });

    const song = await client.callTool({ name: "get_song", arguments: { cid: "101" } });
    expect(song.isError).toBeFalsy();
  });

  it("sync surfaces a network failure as a tool error", async () => {
    const api = stubApi();
    api.listSongs = async () => {
      throw new Error("SIREN unreachable");
    };
    const { client } = await start({ api });
    const result = await client.callTool({ name: "sync", arguments: {} });
    expect(result.isError).toBe(true);
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain("SIREN unreachable");
  });

  it("download rejects a relative dir with an explanation", async () => {
    const { client } = await start({ populate: true });
    const result = await client.callTool({
      name: "download",
      arguments: { targets: ["101"], dir: "music" },
    });
    expect(result.isError).toBe(true);
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toMatch(/absolute|~\//);
  });

  it("download resolves Targets and reports skipped Songs with absolute paths, no network", async () => {
    // a fetchImpl that screams: the skipped path must never touch the network
    const fetchImpl = (() => {
      throw new Error("network must not be touched for skipped downloads");
    }) as unknown as typeof fetch;
    const { client, home } = await start({ populate: true, fetchImpl });
    const libDir = join(home, "siren-library");
    // pre-create the on-disk files exactly where the downloader would put them
    const store = openStore(join(dir, "siren.db"));
    const song = store.getSong("101")!;
    const single = store.getSong("103")!;
    store.close();
    mkdirSync(join(libDir, "Lone Trail OST"), { recursive: true });
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(targetPath(song, libDir), "0123456789");
    writeFileSync(targetPath(single, libDir), "abcdef");

    const progress: number[] = [];
    const result = await client.callTool(
      { name: "download", arguments: { targets: ["Lone Trail", "103"] } },
      undefined,
      { onprogress: (p) => progress.push(p.progress) },
    );
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      dir: string;
      results: { cid: string; path: string; status: string; error?: string }[];
    };
    expect(data.dir).toBe(libDir);
    expect(data.results).toHaveLength(3); // "Lone Trail" fuzzy-hits the Album too → 101, 102; plus 103
    const byCid: Record<string, (typeof data.results)[number]> = Object.fromEntries(
      data.results.map((r) => [r.cid, r]),
    );
    expect(byCid["101"]?.status).toBe("skipped");
    expect(byCid["103"]?.status).toBe("skipped");
    expect(byCid["101"]?.path).toBe(join(libDir, "Lone Trail OST", "01 - Lone Trail.wav"));
    for (const r of data.results) expect(r.path.startsWith("/")).toBe(true);
  });

  it("download with an unresolvable Target is a tool error naming the Target", async () => {
    const { client } = await start({ populate: true });
    const result = await client.callTool({
      name: "download",
      arguments: { targets: ["zzz-nothing-zzz"] },
    });
    expect(result.isError).toBe(true);
    const text = (result.content as { type: string; text: string }[])[0]!.text;
    expect(text).toContain("zzz-nothing-zzz");
  });
});
