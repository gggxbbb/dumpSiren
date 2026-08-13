import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../../src/store/db.js";
import { runSync } from "../../src/sync/sync.js";
import type {
  AlbumDetail,
  AlbumSummary,
  SirenApi,
  SongDetail,
  SongSummary,
  Store,
  SyncProgress,
} from "../../src/types.js";

interface Dataset {
  songs: SongDetail[];
  albums: AlbumDetail[];
}

function makeDataset(songCount: number, albumCount: number): Dataset {
  const albums: AlbumDetail[] = [];
  const songs: SongDetail[] = [];
  for (let a = 0; a < albumCount; a++) {
    const albumCid = `album-${a}`;
    const trackIds: string[] = [];
    // two Songs per Album
    for (let t = 0; t < 2; t++) {
      const idx = a * 2 + t;
      if (idx >= songCount) break;
      trackIds.push(`song-${idx}`);
    }
    albums.push({
      cid: albumCid,
      name: `Album ${a}`,
      artists: [`Artist ${a}`],
      coverUrl: `https://cdn.example.com/${albumCid}.png`,
      coverDeUrl: `https://cdn.example.com/${albumCid}_de.png`,
      intro: `Intro ${a}`,
      belong: "Arknights",
      songs: trackIds.map((cid) => ({ cid, name: `Song ${cid}`, artists: ["MSR"] })),
    });
  }
  for (let i = 0; i < songCount; i++) {
    const album = albums.find((al) => al.songs.some((t) => t.cid === `song-${i}`));
    songs.push({
      cid: `song-${i}`,
      name: `Song song-${i}`,
      albumCid: album ? album.cid : null,
      artists: ["MSR"],
      sourceUrl: `https://cdn.example.com/20260809/song-${i}.wav`,
      lyricUrl: `https://cdn.example.com/20260809/song-${i}.lrc`,
      mvUrl: i % 2 === 0 ? `https://cdn.example.com/song-${i}.mp4` : null,
      mvCoverUrl: null,
      sizeBytes: null, // overridden by the probe during runSync
    });
  }
  return { songs, albums };
}

interface MockApi {
  api: SirenApi;
  maxInFlight: () => number;
  getSongCalls: () => number;
  getAlbumCalls: () => number;
  probeCalls: () => number;
}

/** A scripted SirenApi that tracks concurrent detail fetches. */
function makeMockApi(dataset: Dataset): MockApi {
  let inFlight = 0;
  let peak = 0;
  let songCalls = 0;
  let albumCalls = 0;
  let probes = 0;
  const songSummaries: SongSummary[] = dataset.songs.map((s) => ({
    cid: s.cid,
    name: s.name,
    albumCid: s.albumCid,
    artists: s.artists,
  }));
  const albumSummaries: AlbumSummary[] = dataset.albums.map((a) => ({
    cid: a.cid,
    name: a.name,
    coverUrl: a.coverUrl,
    artists: a.artists,
  }));
  return {
    maxInFlight: () => peak,
    getSongCalls: () => songCalls,
    getAlbumCalls: () => albumCalls,
    probeCalls: () => probes,
    api: {
      listSongs: async () => songSummaries,
      listAlbums: async () => albumSummaries,
      getSong: async (cid) => {
        inFlight += 1;
        if (inFlight > peak) peak = inFlight;
        songCalls += 1;
        try {
          // no real timer: pool runners launch synchronously, so the peak is
          // reached deterministically before any microtask resolution
          await Promise.resolve();
          const song = dataset.songs.find((s) => s.cid === cid);
          if (!song) throw new Error(`unknown song ${cid}`);
          return song;
        } finally {
          inFlight -= 1;
        }
      },
      getAlbumDetail: async (cid) => {
        inFlight += 1;
        if (inFlight > peak) peak = inFlight;
        albumCalls += 1;
        try {
          await Promise.resolve();
          const album = dataset.albums.find((a) => a.cid === cid);
          if (!album) throw new Error(`unknown album ${cid}`);
          return album;
        } finally {
          inFlight -= 1;
        }
      },
      // Deterministic per-song size: song-N → 5_000_000 + N*1_000.
      probeAudioSize: async (url) => {
        probes += 1;
        const song = dataset.songs.find((s) => s.sourceUrl === url);
        if (!song) return null;
        return 5_000_000 + Number(song.cid.slice("song-".length)) * 1_000;
      },
    },
  };
}

describe("runSync", () => {
  let dir: string;
  let store: Store;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-sync-"));
    store = openStore(join(dir, "siren.db"));
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("mirrors every Song and Album detail into the store", async () => {
    const dataset = makeDataset(20, 3);
    const mock = makeMockApi(dataset);
    const events: SyncProgress[] = [];

    await runSync(mock.api, store, (p) => events.push(p));

    expect(store.library()).toHaveLength(20);
    for (const song of dataset.songs) {
      expect(store.getSong(song.cid)).toMatchObject({
        name: song.name,
        artists: song.artists,
        albumCid: song.albumCid,
        sourceUrl: song.sourceUrl,
        lyricUrl: song.lyricUrl,
        hasMv: song.mvUrl !== null,
        sizeBytes: 5_000_000 + Number(song.cid.slice("song-".length)) * 1_000,
      });
    }
    const album = store.getAlbum("album-0");
    expect(album).toMatchObject({ name: "Album 0", intro: "Intro 0" });
    expect(album?.tracks).toEqual([
      { cid: "song-0", trackNumber: 1 },
      { cid: "song-1", trackNumber: 2 },
    ]);
    // detail fetch happened for every entry (list-only fields would lack sourceUrl)
    expect(mock.getSongCalls()).toBe(20);
    expect(mock.getAlbumCalls()).toBe(3);
  });

  it("reports fetched/total progress per phase", async () => {
    const dataset = makeDataset(20, 3);
    const mock = makeMockApi(dataset);
    const events: SyncProgress[] = [];

    await runSync(mock.api, store, (p) => events.push(p));

    const songEvents = events.filter((e) => e.phase === "songs");
    const albumEvents = events.filter((e) => e.phase === "albums");
    expect(songEvents).toHaveLength(20);
    expect(albumEvents).toHaveLength(3);
    expect(songEvents[0]).toEqual({ phase: "songs", fetched: 1, total: 20 });
    expect(songEvents.at(-1)).toEqual({ phase: "songs", fetched: 20, total: 20 });
    expect(albumEvents[0]).toEqual({ phase: "albums", fetched: 1, total: 3 });
    expect(albumEvents.at(-1)).toEqual({ phase: "albums", fetched: 3, total: 3 });
    // songs phase completes before albums phase starts
    expect(events.indexOf(albumEvents[0]!)).toBeGreaterThan(events.indexOf(songEvents.at(-1)!));
  });

  it("never exceeds 8 concurrent detail fetches", async () => {
    const dataset = makeDataset(20, 12);
    const mock = makeMockApi(dataset);

    await runSync(mock.api, store);

    expect(mock.maxInFlight()).toBeLessThanOrEqual(8);
    // with ≥8 pending items and real async work, the pool saturates
    expect(mock.maxInFlight()).toBe(8);
  });

  it("HEAD-probes and stores the audio size per song; songs without audio are never probed", async () => {
    const dataset = makeDataset(20, 3);
    // one song without audio: never probed, sizeBytes stays null
    dataset.songs[0] = { ...dataset.songs[0]!, sourceUrl: null };
    const mock = makeMockApi(dataset);

    await runSync(mock.api, store);

    expect(mock.probeCalls()).toBe(19);
    expect(store.getSong("song-0")?.sizeBytes).toBeNull();
    expect(store.getSong("song-3")?.sizeBytes).toBe(5_003_000);
  });

  it("full refresh: a second sync replaces stale rows (ADR-0002)", async () => {
    const first = makeDataset(20, 3);
    await runSync(makeMockApi(first).api, store);
    expect(store.library()).toHaveLength(20);

    // upstream shrinks: songs 0-4 remain (song-0 renamed, URL rotated), albums 0-1 gone
    const remaining = first.songs.slice(0, 5).map((s) => ({
      ...s,
      name: s.cid === "song-0" ? "Song Zero (Renamed)" : s.name,
      sourceUrl: `https://cdn.example.com/20260901/${s.cid}.wav`,
    }));
    const second: Dataset = { songs: remaining, albums: first.albums.slice(2) };
    await runSync(makeMockApi(second).api, store);

    expect(store.library()).toHaveLength(5);
    expect(store.getSong("song-7")).toBeNull();
    expect(store.getSong("song-0")).toMatchObject({
      name: "Song Zero (Renamed)",
      sourceUrl: "https://cdn.example.com/20260901/song-0.wav",
    });
    expect(store.getAlbum("album-0")).toBeNull();
    expect(store.getAlbum("album-2")).not.toBeNull();
  });

  it("propagates API failures instead of writing a partial snapshot", async () => {
    const dataset = makeDataset(4, 1);
    const mock = makeMockApi(dataset);
    const failing: SirenApi = {
      ...mock.api,
      getSong: async (cid) => {
        if (cid === "song-2") throw new Error("boom");
        return mock.api.getSong(cid);
      },
    };

    await expect(runSync(failing, store)).rejects.toThrow("boom");
    expect(store.library()).toEqual([]);
  });

  it("works without a progress callback", async () => {
    const dataset = makeDataset(2, 1);
    await expect(runSync(makeMockApi(dataset).api, store)).resolves.toBeUndefined();
    expect(store.library()).toHaveLength(2);
  });
});
