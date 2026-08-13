import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { downloadSongs } from "../../src/download/downloader.js";
import type { LibraryRow } from "../../src/types.js";

const albumSong: LibraryRow = {
  cid: "100",
  name: "毛茸茸大决战！",
  artists: ["MSR"],
  albumCid: "A1",
  albumName: "Fluffy OST",
  trackNumber: 3,
  sourceUrl: "https://cdn.example.com/audio/s100.wav",
  lyricUrl: "https://cdn.example.com/audio/s100.lrc",
  hasMv: false,
  sizeBytes: null,
};

const singleSong: LibraryRow = {
  cid: "101",
  name: "Lone Trail",
  artists: ["MSR"],
  albumCid: null,
  albumName: null,
  trackNumber: null,
  sourceUrl: "https://cdn.example.com/audio/s101.wav",
  lyricUrl: null,
  hasMv: false,
  sizeBytes: null,
};

const illegalSong: LibraryRow = {
  cid: "102",
  name: "A/B:C?",
  artists: ["MSR"],
  albumCid: "A2",
  albumName: "Weird<Album>|Name",
  trackNumber: 1,
  sourceUrl: "https://cdn.example.com/audio/s102.wav",
  lyricUrl: null,
  hasMv: false,
  sizeBytes: null,
};

const noSourceSong: LibraryRow = {
  cid: "103",
  name: "No Source",
  artists: ["MSR"],
  albumCid: null,
  albumName: null,
  trackNumber: null,
  sourceUrl: null,
  lyricUrl: null,
  hasMv: false,
  sizeBytes: null,
};

/** Scripted fetch: url → Response factory; tracks call count. */
function scriptedFetch(handlers: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const handler = handlers[url];
    if (!handler) return new Response("not found", { status: 404 });
    return handler();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const ok = (body: string) => () => new Response(body, { status: 200 });

describe("downloadSongs", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-dl-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("lays out album songs as <dir>/<Album>/<NN> - <Name>.<ext>", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s100.wav": ok("AUDIO"),
      "https://cdn.example.com/audio/s100.lrc": ok("LYRIC"),
    });
    const results = await downloadSongs([albumSong], { dir, fetchImpl });
    expect(results).toEqual([
      {
        cid: "100",
        path: join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.wav"),
        status: "downloaded",
      },
    ]);
    expect(readFileSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.wav"), "utf8")).toBe("AUDIO");
  });

  it("files album-less songs under _singles/ without a number", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": ok("AUDIO"),
    });
    const results = await downloadSongs([singleSong], { dir, fetchImpl });
    expect(results[0]!.status).toBe("downloaded");
    expect(results[0]!.path).toBe(join(dir, "_singles", "Lone Trail.wav"));
    expect(readFileSync(join(dir, "_singles", "Lone Trail.wav"), "utf8")).toBe("AUDIO");
  });

  it("sanitizes filesystem-illegal characters in names", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s102.wav": ok("AUDIO"),
    });
    const results = await downloadSongs([illegalSong], { dir, fetchImpl });
    expect(results[0]!.status).toBe("downloaded");
    expect(results[0]!.path).toBe(join(dir, "Weird_Album__Name", "01 - A_B_C_.wav"));
  });

  it("skips existing files without fetching", async () => {
    const target = join(dir, "_singles", "Lone Trail.wav");
    mkdirSync(join(dir, "_singles"), { recursive: true });
    writeFileSync(target, "OLD");
    const { fetchImpl, calls } = scriptedFetch({});
    const results = await downloadSongs([singleSong], { dir, fetchImpl });
    expect(results).toEqual([{ cid: "101", path: target, status: "skipped" }]);
    expect(calls).toEqual([]);
    expect(readFileSync(target, "utf8")).toBe("OLD");
  });

  it("re-downloads existing files with force", async () => {
    mkdirSync(join(dir, "_singles"), { recursive: true });
    const target = join(dir, "_singles", "Lone Trail.wav");
    writeFileSync(target, "OLD");
    const { fetchImpl, calls } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": ok("NEW"),
    });
    const results = await downloadSongs([singleSong], { dir, force: true, fetchImpl });
    expect(results[0]!.status).toBe("downloaded");
    expect(calls).toEqual(["https://cdn.example.com/audio/s101.wav"]);
    expect(readFileSync(target, "utf8")).toBe("NEW");
  });

  it("writes a same-basename .lrc sidecar when lyricUrl is present", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s100.wav": ok("AUDIO"),
      "https://cdn.example.com/audio/s100.lrc": ok("[00:00] lyric"),
    });
    await downloadSongs([albumSong], { dir, fetchImpl });
    expect(readFileSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.lrc"), "utf8")).toBe(
      "[00:00] lyric",
    );
  });

  it("suppresses the .lrc sidecar with lyric: false", async () => {
    const { fetchImpl, calls } = scriptedFetch({
      "https://cdn.example.com/audio/s100.wav": ok("AUDIO"),
      "https://cdn.example.com/audio/s100.lrc": ok("[00:00] lyric"),
    });
    await downloadSongs([albumSong], { dir, lyric: false, fetchImpl });
    expect(calls).toEqual(["https://cdn.example.com/audio/s100.wav"]);
  });

  it("marks non-2xx songs failed and still completes the rest", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": ok("AUDIO"),
      // s100.wav unhandled → 404
    });
    const results = await downloadSongs([albumSong, singleSong], { dir, fetchImpl });
    expect(results[0]!.status).toBe("failed");
    expect(results[0]!.cid).toBe("100");
    expect(results[0]!.error).toContain("404");
    expect(results[1]).toEqual({
      cid: "101",
      path: join(dir, "_singles", "Lone Trail.wav"),
      status: "downloaded",
    });
  });

  it("fails cleanly when sourceUrl is null without fetching", async () => {
    const { fetchImpl, calls } = scriptedFetch({});
    const results = await downloadSongs([noSourceSong], { dir, fetchImpl });
    expect(results[0]!.status).toBe("failed");
    expect(results[0]!.error).toBe("no sourceUrl");
    expect(calls).toEqual([]);
  });
});
