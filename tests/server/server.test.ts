import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../../src/store/db.js";
import { targetPath } from "../../src/download/downloader.js";
import { buildServer } from "../../src/server/server.js";
import type { SirenApi, Snapshot, Store } from "../../src/types.js";

function fixtureSnapshot(): Snapshot {
  return {
    albums: [
      {
        cid: "album-1",
        name: "Sparkling OST",
        artists: ["MSR"],
        coverUrl: "https://cdn.example.com/album-1.png",
        coverDeUrl: "https://cdn.example.com/album-1_de.png",
        intro: "first album",
        belong: "Arknights",
        songs: [{ cid: "song-1", name: "Sparkling Day", artists: ["MSR"] }],
      },
    ],
    songs: [
      {
        cid: "song-1",
        name: "Sparkling Day",
        albumCid: "album-1",
        artists: ["MSR"],
        sourceUrl: "https://cdn.example.com/audio/song-1.wav",
        lyricUrl: "https://cdn.example.com/audio/song-1.lrc",
        mvUrl: null,
        mvCoverUrl: null,
        sizeBytes: 98_765_432,
      },
      {
        cid: "song-2",
        name: "毛茸茸大决战！",
        albumCid: null,
        artists: ["MSR"],
        sourceUrl: "https://cdn.example.com/audio/song-2.wav",
        lyricUrl: null,
        mvUrl: null,
        mvCoverUrl: null,
        sizeBytes: null,
      },
    ],
  };
}

/** Scripted boundary HTTP: audio and lyric bodies keyed off the URL. */
const scriptedFetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.endsWith(".lrc")) return new Response("[00:00.00] lyric text");
  if (url.includes("/audio/")) return new Response(`AUDIO:${url}`);
  return new Response("not found", { status: 404 });
}) as typeof fetch;

/**
 * A scripted fetch whose audio responses block on a gate (lyrics and other
 * URLs resolve immediately). Lets a test hold a download-all in the
 * "running" state deterministically — no wall-clock timers.
 */
function makeGatedFetch(): { fetch: typeof fetch; open: () => void } {
  // lib ES2022 / Node 20: no Promise.withResolvers — executor form it is
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    open,
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(".lrc")) return new Response("[00:00.00] lyric text");
      if (url.includes("/audio/")) {
        await gate;
        return new Response(`AUDIO:${url}`);
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch,
  };
}

interface MockApi {
  api: SirenApi;
  /** Open the gate so a pending sync can proceed past the list calls. */
  open: () => void;
}

/**
 * A scripted SirenApi over `snapshot`. List calls block on a gate so a test
 * can hold a sync in the "running" state deterministically (no timers);
 * detail fetches resolve immediately once the lists have resolved.
 */
function makeGatedApi(snapshot: Snapshot): MockApi {
  // lib ES2022 / Node 20: no Promise.withResolvers — executor form it is
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    open,
    api: {
      listSongs: async () => {
        await gate;
        return snapshot.songs.map((s) => ({
          cid: s.cid,
          name: s.name,
          albumCid: s.albumCid,
          artists: s.artists,
        }));
      },
      getSong: async (cid) => {
        const song = snapshot.songs.find((s) => s.cid === cid);
        if (!song) throw new Error(`unknown song ${cid}`);
        return song;
      },
      listAlbums: async () => {
        await gate;
        return snapshot.albums.map((a) => ({
          cid: a.cid,
          name: a.name,
          coverUrl: a.coverUrl,
          artists: a.artists,
        }));
      },
      getAlbumDetail: async (cid) => {
        const album = snapshot.albums.find((a) => a.cid === cid);
        if (!album) throw new Error(`unknown album ${cid}`);
        return album;
      },
      probeAudioSize: async () => 12_345_678,
    },
  };
}

/** Drain an SSE response body to completion. */
async function readSse(res: Response): Promise<string> {
  const body = res.body;
  if (!body) throw new Error("no SSE body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
}

describe("buildServer", () => {
  let dir: string;
  let libDir: string;
  let store: Store;
  let mock: MockApi;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-server-"));
    libDir = join(dir, "library");
    store = openStore(join(dir, "siren.db"));
    store.replaceAll(fixtureSnapshot());
    mock = makeGatedApi(fixtureSnapshot());
    mock.open();
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe("GET /api/search", () => {
    it("returns FTS hits matching the query", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/api/search?q=%E5%A4%A7%E5%86%B3%E6%88%98");
      expect(res.status).toBe(200);
      const body = (await res.json()) as { hits: { cid: string; name: string }[]; total: number };
      expect(body.hits).toHaveLength(1);
      expect(body.hits[0]).toMatchObject({ cid: "song-2", name: "毛茸茸大决战！" });
      expect(body.total).toBe(1);
    });

    it("honors the limit parameter", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/api/search?q=MSR&limit=1");
      expect(res.status).toBe(200);
      const body = (await res.json()) as { hits: unknown[]; total: number };
      expect(body.hits).toHaveLength(1);
      expect(body.total).toBeGreaterThan(1);
    });

    it("400s when q is missing or empty", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      expect((await app.request("/api/search")).status).toBe(400);
      expect((await app.request("/api/search?q=")).status).toBe(400);
      expect((await app.request("/api/search?q=%20%20")).status).toBe(400);
    });
  });

  describe("GET /api/status", () => {
    it("reports downloaded state from real files in the library dir", async () => {
      const song1 = store.getSong("song-1");
      if (!song1) throw new Error("fixture missing");
      mkdirSync(join(libDir, "Sparkling OST"), { recursive: true });
      writeFileSync(targetPath(song1, libDir), "bytes");

      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/api/status");
      expect(res.status).toBe(200);
      const body = (await res.json()) as { songs: { cid: string; downloaded: boolean }[] };
      expect(body.songs).toHaveLength(2);
      expect(body.songs).toContainEqual({ cid: "song-1", downloaded: true });
      expect(body.songs).toContainEqual({ cid: "song-2", downloaded: false });
    });
  });

  describe("GET /api/dump", () => {
    it("dumps json with the right content type", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/api/dump?format=json");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      const rows = (await res.json()) as { cid: string; albumName: string | null }[];
      expect(rows).toHaveLength(2);
      expect(rows).toContainEqual(
        expect.objectContaining({ cid: "song-1", albumName: "Sparkling OST", trackNumber: 1 }),
      );
    });

    it("dumps csv with the right content type", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/api/dump?format=csv");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/csv");
      const text = await res.text();
      expect(text).toContain("cid,name,artists,albumCid");
      expect(text).toContain("毛茸茸大决战！");
    });

    it("dumps xml with the right content type", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/api/dump?format=xml");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/xml");
      const text = await res.text();
      expect(text).toContain("<songs>");
      expect(text).toContain("<name>Sparkling Day</name>");
    });

    it("restricts the dump to one Album", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/api/dump?format=json&album=album-1");
      expect(res.status).toBe(200);
      const rows = (await res.json()) as { cid: string }[];
      expect(rows.map((r) => r.cid)).toEqual(["song-1"]);
    });

    it("400s on an unknown format", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/api/dump?format=yaml");
      expect(res.status).toBe(400);
    });
  });

  describe("POST /api/download", () => {
    it("downloads a known CID into the CLI layout via fetchImpl", async () => {
      const { app } = buildServer({
        store,
        api: mock.api,
        dir: libDir,
        fetchImpl: scriptedFetch,
      });
      const res = await app.request("/api/download", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cid: "song-1" }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        result: { cid: string; status: string; path: string };
      };
      expect(body.result).toMatchObject({ cid: "song-1", status: "downloaded" });
      const song = store.getSong("song-1");
      if (!song) throw new Error("fixture missing");
      const path = targetPath(song, libDir);
      expect(body.result.path).toBe(path);
      // CLI layout: <dir>/<Album>/<NN> - <Name>.<ext>
      expect(path).toBe(join(libDir, "Sparkling OST", "01 - Sparkling Day.wav"));
      expect(readFileSync(path, "utf8")).toBe("AUDIO:https://cdn.example.com/audio/song-1.wav");
      // lyric sidecar landed too
      expect(existsSync(path.replace(/\.wav$/, ".lrc"))).toBe(true);
    });

    it("404s on an unknown CID", async () => {
      const { app } = buildServer({
        store,
        api: mock.api,
        dir: libDir,
        fetchImpl: scriptedFetch,
      });
      const res = await app.request("/api/download", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cid: "nope" }),
      });
      expect(res.status).toBe(404);
    });
  });

  describe("sync trigger + SSE progress", () => {
    it("streams progress events and a terminal done; single-flight returns 409", async () => {
      // hold the sync inside the list calls so the whole HTTP dance is
      // deterministic — no wall-clock timers involved
      const gated = makeGatedApi(fixtureSnapshot());
      const { app } = buildServer({ store, api: gated.api, dir: libDir });

      const started = await app.request("/api/sync", { method: "POST" });
      expect(started.status).toBe(202);
      expect(await started.json()).toEqual({ started: true });

      // single-flight: a second trigger while running is rejected
      const again = await app.request("/api/sync", { method: "POST" });
      expect(again.status).toBe(409);

      // streamSSE registers the SSE listener synchronously, before
      // app.request resolves, so every progress event is captured
      const sse = await app.request("/api/sync/progress");
      expect(sse.status).toBe(200);
      expect(sse.headers.get("content-type")).toContain("text/event-stream");

      gated.open();
      const text = await readSse(sse);

      // at least one fetched/total progress event per phase
      expect(text).toMatch(/data: \{"phase":"songs","fetched":\d+,"total":2\}/);
      expect(text).toMatch(/data: \{"phase":"albums","fetched":1,"total":1\}/);
      // terminal done event carrying the final progress
      expect(text).toMatch(/event: done\ndata: \{"phase":"albums","fetched":1,"total":1\}/);

      // the background sync really mirrored into the store
      expect(store.getSong("song-1")).not.toBeNull();
      expect(store.getAlbum("album-1")).not.toBeNull();
    });

    it("surfaces a failed sync through the done event, not the POST response", async () => {
      const gated = makeGatedApi(fixtureSnapshot());
      const failing: SirenApi = {
        ...gated.api,
        getSong: async () => {
          throw new Error("boom");
        },
      };
      const { app } = buildServer({ store, api: failing, dir: libDir });

      const started = await app.request("/api/sync", { method: "POST" });
      expect(started.status).toBe(202);
      const sse = await app.request("/api/sync/progress");
      gated.open();
      const text = await readSse(sse);
      expect(text).toMatch(/event: done\ndata: \{"error":"boom"\}/);
    });

    it("answers done idle immediately when no sync is running", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const sse = await app.request("/api/sync/progress");
      expect(sse.status).toBe(200);
      const text = await readSse(sse);
      expect(text).toContain('event: done\ndata: {"status":"idle"}');
    });
  });

  describe("POST /api/download-all + SSE progress", () => {
    it("downloads every missing Song with start/song-done frames and a complete summary", async () => {
      const gated = makeGatedFetch();
      const { app } = buildServer({ store, api: mock.api, dir: libDir, fetchImpl: gated.fetch });

      const started = await app.request("/api/download-all", { method: "POST" });
      expect(started.status).toBe(202);
      expect(await started.json()).toEqual({ started: true });

      // hold the batch inside the audio fetches so the SSE attach is
      // deterministic — same trick as the sync tests. The first Song's
      // `start` frame is broadcast synchronously with the POST (before any
      // client can subscribe), so assertions start from Song 2.
      const sse = await app.request("/api/download-all/progress");
      expect(sse.status).toBe(200);
      expect(sse.headers.get("content-type")).toContain("text/event-stream");

      gated.open();
      const text = await readSse(sse);

      expect(text).toMatch(
        /data: \{"type":"start","cid":"song-2","name":"毛茸茸大决战！","index":1,"total":2\}/,
      );
      expect(text).toMatch(
        /data: \{"type":"song-done","cid":"song-1","status":"downloaded","index":0,"total":2\}/,
      );
      expect(text).toMatch(
        /data: \{"type":"song-done","cid":"song-2","status":"downloaded","index":1,"total":2\}/,
      );
      expect(text).toMatch(
        /event: done\ndata: \{"type":"complete","downloaded":2,"skipped":0,"failed":0\}/,
      );

      // both songs really landed in the CLI layout
      const song1 = store.getSong("song-1");
      const song2 = store.getSong("song-2");
      if (!song1 || !song2) throw new Error("fixture missing");
      expect(readFileSync(targetPath(song1, libDir), "utf8")).toContain("AUDIO:");
      expect(readFileSync(targetPath(song2, libDir), "utf8")).toContain("AUDIO:");
    });

    it("rejects a second batch with 409 while one is running", async () => {
      const gated = makeGatedFetch();
      const { app } = buildServer({ store, api: mock.api, dir: libDir, fetchImpl: gated.fetch });

      const first = await app.request("/api/download-all", { method: "POST" });
      expect(first.status).toBe(202);
      const again = await app.request("/api/download-all", { method: "POST" });
      expect(again.status).toBe(409);
      gated.open();
    });

    it("answers 200 started:false when every Song is already on disk", async () => {
      const song1 = store.getSong("song-1");
      const song2 = store.getSong("song-2");
      if (!song1 || !song2) throw new Error("fixture missing");
      mkdirSync(join(libDir, "Sparkling OST"), { recursive: true });
      mkdirSync(join(libDir, "_singles"), { recursive: true });
      writeFileSync(targetPath(song1, libDir), "bytes");
      writeFileSync(targetPath(song2, libDir), "bytes");

      const { app } = buildServer({ store, api: mock.api, dir: libDir, fetchImpl: scriptedFetch });
      const res = await app.request("/api/download-all", { method: "POST" });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ started: false, reason: "nothing to download" });
    });

    it("answers done idle immediately when no batch is running", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const sse = await app.request("/api/download-all/progress");
      const text = await readSse(sse);
      expect(text).toContain('event: done\ndata: {"status":"idle"}');
    });

    it("reports per-song failures in the complete summary without aborting the batch", async () => {
      // every audio fetch blocks on the gate so the SSE attaches while the
      // job runs; song-1's 404 is decided only after the gate opens, so its
      // song-done frame is captured too
      let open!: () => void;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const fetchImpl = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith(".lrc")) return new Response("[00:00.00] lyric text");
        if (url.includes("/audio/")) {
          await gate;
          if (url.includes("/audio/song-1")) return new Response("nope", { status: 404 });
          return new Response(`AUDIO:${url}`);
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;
      const { app } = buildServer({ store, api: mock.api, dir: libDir, fetchImpl });

      const started = await app.request("/api/download-all", { method: "POST" });
      expect(started.status).toBe(202);
      const sse = await app.request("/api/download-all/progress");
      open();
      const text = await readSse(sse);

      expect(text).toMatch(
        /data: \{"type":"song-done","cid":"song-1","status":"failed","error":"HTTP 404","index":0,"total":2\}/,
      );
      expect(text).toMatch(
        /data: \{"type":"song-done","cid":"song-2","status":"downloaded","index":1,"total":2\}/,
      );
      expect(text).toMatch(
        /event: done\ndata: \{"type":"complete","downloaded":1,"skipped":0,"failed":1\}/,
      );
    });
  });

  describe("static library hosting", () => {
    it("serves a library file in full", async () => {
      mkdirSync(libDir, { recursive: true });
      writeFileSync(join(libDir, "clip.wav"), "hello world");
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/library/clip.wav");
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("hello world");
    });

    it("answers Range requests with 206 partial content", async () => {
      mkdirSync(libDir, { recursive: true });
      writeFileSync(join(libDir, "clip.wav"), "hello world");
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/library/clip.wav", {
        headers: { range: "bytes=0-3" },
      });
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe("bytes 0-3/11");
      expect(res.headers.get("content-length")).toBe("4");
      expect(await res.text()).toBe("hell");
    });

    it("404s for files not in the library", async () => {
      mkdirSync(libDir, { recursive: true });
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      expect((await app.request("/library/missing.wav")).status).toBe(404);
    });
  });

  describe("public console hosting", () => {
    it("does not 500 when public/ is absent", async () => {
      const { app } = buildServer({ store, api: mock.api, dir: libDir });
      const res = await app.request("/");
      expect(res.status).not.toBe(500);
    });
  });
});
