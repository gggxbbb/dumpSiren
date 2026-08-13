import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSyncCommand } from "../src/cli/commands/sync.js";
import { createUI, type UI } from "../src/cli/presentation/index.js";
import { openStore } from "../src/store/db.js";
import type {
  AlbumDetail,
  SirenApi,
  SongDetail,
  Store,
} from "../src/types.js";

class MemoryStream extends Writable {
  private chunks: string[] = [];
  override _write(chunk: unknown, _encoding: string, callback: () => void): void {
    this.chunks.push(String(chunk));
    callback();
  }
  text(): string {
    return this.chunks.join("");
  }
}

function makeDataset(songCount: number, albumCount: number): { songs: SongDetail[]; albums: AlbumDetail[] } {
  const albums: AlbumDetail[] = [];
  const songs: SongDetail[] = [];
  for (let a = 0; a < albumCount; a++) {
    albums.push({
      cid: `album-${a}`,
      name: `Album ${a}`,
      artists: [`Artist ${a}`],
      coverUrl: `https://cdn.example.com/album-${a}.png`,
      coverDeUrl: `https://cdn.example.com/album-${a}_de.png`,
      intro: `Intro ${a}`,
      belong: "Arknights",
      songs: [],
    });
  }
  for (let i = 0; i < songCount; i++) {
    songs.push({
      cid: `song-${i}`,
      name: `Song ${i}`,
      albumCid: null,
      artists: ["MSR"],
      sourceUrl: `https://cdn.example.com/song-${i}.wav`,
      lyricUrl: null,
      mvUrl: null,
      mvCoverUrl: null,
      sizeBytes: null, // overridden by the probe during runSync
    });
  }
  return { songs, albums };
}

function makeApi(dataset: { songs: SongDetail[]; albums: AlbumDetail[] }): SirenApi {
  return {
    listSongs: async () =>
      dataset.songs.map((s) => ({ cid: s.cid, name: s.name, albumCid: s.albumCid, artists: s.artists })),
    listAlbums: async () =>
      dataset.albums.map((a) => ({ cid: a.cid, name: a.name, coverUrl: a.coverUrl, artists: a.artists })),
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
    probeAudioSize: async (url) => {
      const song = dataset.songs.find((s) => s.sourceUrl === url);
      return song ? 42_000_000 : null;
    },
  };
}

describe("runSyncCommand", () => {
  let dir: string;
  let dbPath: string;
  let store: Store;
  let out: MemoryStream;
  let err: MemoryStream;
  let ui: UI;
  let savedExitCode: typeof process.exitCode;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-cli-sync-"));
    dbPath = join(dir, "siren.db");
    store = openStore(dbPath);
    out = new MemoryStream();
    err = new MemoryStream();
    // non-interactive, no color, unicode symbols: spinner updates are no-ops,
    // stop/fail fall to static lines — assertions stay semantic
    ui = createUI({ out, err, caps: { interactive: false, prompts: false, color: false, unicode: true } });
    savedExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = savedExitCode;
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("syncs the store and reports songs/albums/elapsed on the final line", async () => {
    const dataset = makeDataset(20, 3);
    await runSyncCommand(store, dbPath, ui, makeApi(dataset));

    expect(store.library()).toHaveLength(20);
    expect(store.getAlbum("album-2")).not.toBeNull();

    // sync emits no result data: stdout stays pristine
    expect(out.text()).toBe("");

    const text = err.text();
    expect(text).toContain("Syncing SIREN metadata");
    expect(text).toContain(dbPath);
    expect(text).toMatch(/✓ Sync complete · 20 songs · 3 albums · \d+\.\ds/);
    // non-interactive: only static lines, no in-place animation
    expect(text).not.toContain("\r");
    expect(process.exitCode).toBeUndefined();
  });

  it("reports newly added songs and albums on a first sync", async () => {
    const dataset = makeDataset(20, 3);
    await runSyncCommand(store, dbPath, ui, makeApi(dataset));

    expect(err.text()).toMatch(
      /✓ Sync complete · 20 songs · 3 albums · \d+\.\ds · \+20 songs · \+3 albums/,
    );
  });

  it("omits the change segment when a re-sync finds no changes", async () => {
    const dataset = makeDataset(5, 1);
    await runSyncCommand(store, dbPath, ui, makeApi(dataset));
    err.chunks.length = 0;

    await runSyncCommand(store, dbPath, ui, makeApi(dataset));

    const line = err.text().split("\n").find((l) => l.includes("Sync complete"));
    expect(line).toMatch(/✓ Sync complete · 5 songs · 1 albums · \d+\.\ds$/);
  });

  it("reports added and removed songs/albums vs the previous mirror", async () => {
    const dataset = makeDataset(4, 2);
    const api = makeApi(dataset);
    await runSyncCommand(store, dbPath, ui, api);

    // mutate: drop song-1, add song-99, drop album-1
    dataset.songs = dataset.songs.filter((s) => s.cid !== "song-1");
    dataset.songs.push({
      cid: "song-99",
      name: "Song 99",
      albumCid: null,
      artists: ["MSR"],
      sourceUrl: "https://cdn.example.com/song-99.wav",
      lyricUrl: null,
      mvUrl: null,
      mvCoverUrl: null,
      sizeBytes: null,
    });
    dataset.albums = dataset.albums.filter((a) => a.cid !== "album-1");
    err.chunks.length = 0;

    await runSyncCommand(store, dbPath, ui, api);

    expect(err.text()).toMatch(
      /✓ Sync complete · 4 songs · 1 albums · \d+\.\ds · \+1\/-1 songs · -1 albums/,
    );
  });

  it("maps progress callbacks to Songs/Albums spinner labels in phase order", async () => {    const dataset = makeDataset(4, 2);
    const labels: string[] = [];
    const wrapped: UI = {
      ...ui,
      spinner(label) {
        labels.push(label);
        const inner = ui.spinner(label);
        return {
          update: (next) => {
            labels.push(next);
            inner.update(next);
          },
          stop: (message) => inner.stop(message),
          fail: (message) => inner.fail(message),
        };
      },
    };

    await runSyncCommand(store, dbPath, wrapped, makeApi(dataset));

    expect(labels[0]).toBe("Fetching song and album lists");
    const songLabels = labels.filter((l) => l.startsWith("Songs "));
    const albumLabels = labels.filter((l) => l.startsWith("Albums "));
    expect(songLabels).toEqual(["Songs 1/4", "Songs 2/4", "Songs 3/4", "Songs 4/4"]);
    expect(albumLabels).toEqual(["Albums 1/2", "Albums 2/2"]);
    expect(labels.indexOf(albumLabels[0]!)).toBeGreaterThan(labels.indexOf(songLabels.at(-1)!));
  });

  it("fails with a single ✗ line plus indented detail and exit code 1", async () => {
    const dataset = makeDataset(4, 1);
    const base = makeApi(dataset);
    const failing: SirenApi = {
      ...base,
      getSong: async (cid) => {
        if (cid === "song-1") throw new Error("network unreachable");
        return base.getSong(cid);
      },
    };

    await runSyncCommand(store, dbPath, ui, failing);

    expect(process.exitCode).toBe(1);
    // full-refresh semantics: nothing partial was written
    expect(store.library()).toEqual([]);
    expect(out.text()).toBe("");

    const lines = err.text().split("\n");
    const failLines = lines.filter((l) => l.includes("✗"));
    expect(failLines).toEqual(["✗ Sync failed"]);
    expect(lines).toContain("    network unreachable");
    // no stack trace on the default error path
    expect(err.text()).not.toContain("    at ");
  });
});
