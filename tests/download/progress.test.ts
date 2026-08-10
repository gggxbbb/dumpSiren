import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  downloadSongs,
  type SongEvent,
  type SpawnResult,
} from "../../src/download/downloader.js";
import { controlPathFor, downloadToPart } from "../../src/download/part.js";
import type { LibraryRow } from "../../src/types.js";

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
};

/** Scripted fetch recording (url, Range header) of every call. */
function capturingFetch(handler: (url: string) => Response) {
  const calls: { url: string; range: string | null }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, range: (init?.headers as Record<string, string> | undefined)?.Range ?? null });
    return handler(url);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** Response whose body arrives as the given chunks (one enqueue per chunk). */
function chunkedResponse(
  chunks: string[],
  opts: { status?: number; headers?: Record<string, string> } = {},
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: opts.status ?? 200, headers: opts.headers });
}

/** Scripted ffmpeg (exitCode 0 writes a fake .flac to the output argv). */
function scriptedSpawn(exitCode: number, stderr = "") {
  const spawnImpl = async (_command: string, args: readonly string[]): Promise<SpawnResult> => {
    if (exitCode === 0) writeFileSync(args[args.length - 1]!, "FAKEFLAC");
    return { code: exitCode, stderr };
  };
  return { spawnImpl };
}

type ByteCall = [number, number | null];

describe("downloadToPart onBytes", () => {
  let dir: string;
  let part: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-progress-"));
    part = join(dir, "payload.part");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function seedPart(contents: string, size: number | null) {
    writeFileSync(part, contents);
    writeFileSync(
      controlPathFor(part),
      JSON.stringify({ url: singleSong.sourceUrl, size }),
    );
  }

  it("fresh 200 reports cumulative bytes from 0 with Content-Length total", async () => {
    const { fetchImpl } = capturingFetch(() =>
      chunkedResponse(["AU", "DI", "O"], { headers: { "content-length": "5" } }),
    );
    const seen: ByteCall[] = [];
    await downloadToPart(singleSong.sourceUrl!, part, fetchImpl, (received, total) =>
      seen.push([received, total]),
    );
    expect(seen).toEqual([
      [2, 5],
      [4, 5],
      [5, 5],
    ]);
    expect(readFileSync(part, "utf8")).toBe("AUDIO");
  });

  it("reports null total when Content-Length is absent", async () => {
    const { fetchImpl } = capturingFetch(() => chunkedResponse(["AUDIO"]));
    const seen: ByteCall[] = [];
    await downloadToPart(singleSong.sourceUrl!, part, fetchImpl, (received, total) =>
      seen.push([received, total]),
    );
    expect(seen).toEqual([[5, null]]);
  });

  it("206 resume starts at the existing part size, total from Content-Range", async () => {
    seedPart("AUD", 5);
    const { fetchImpl, calls } = capturingFetch(() =>
      chunkedResponse(["I", "O"], {
        status: 206,
        headers: { "content-range": "bytes 3-4/5", "content-length": "2" },
      }),
    );
    const seen: ByteCall[] = [];
    await downloadToPart(singleSong.sourceUrl!, part, fetchImpl, (received, total) =>
      seen.push([received, total]),
    );
    expect(calls[0]!.range).toBe("bytes=3-");
    expect(seen).toEqual([
      [4, 5],
      [5, 5],
    ]);
    expect(readFileSync(part, "utf8")).toBe("AUDIO");
  });

  it("200 ignoring the Range truncates and restarts counting from 0", async () => {
    seedPart("AUD", 5);
    const { fetchImpl, calls } = capturingFetch(() =>
      chunkedResponse(["AU", "DIO"], { headers: { "content-length": "5" } }),
    );
    const seen: ByteCall[] = [];
    await downloadToPart(singleSong.sourceUrl!, part, fetchImpl, (received, total) =>
      seen.push([received, total]),
    );
    expect(calls[0]!.range).toBe("bytes=3-");
    expect(seen).toEqual([
      [2, 5],
      [5, 5],
    ]);
    expect(readFileSync(part, "utf8")).toBe("AUDIO");
  });

  it("416 (part already complete) reports the full size once and keeps the part", async () => {
    seedPart("AUDIO", null);
    const { fetchImpl } = capturingFetch(() => chunkedResponse([], { status: 416 }));
    const seen: ByteCall[] = [];
    await downloadToPart(singleSong.sourceUrl!, part, fetchImpl, (received, total) =>
      seen.push([received, total]),
    );
    expect(seen).toEqual([[5, 5]]);
    expect(readFileSync(part, "utf8")).toBe("AUDIO");
  });

  it("omitting onBytes downloads identically without any accounting", async () => {
    const { fetchImpl } = capturingFetch(() =>
      chunkedResponse(["AU", "DIO"], { headers: { "content-length": "5" } }),
    );
    await downloadToPart(singleSong.sourceUrl!, part, fetchImpl);
    expect(readFileSync(part, "utf8")).toBe("AUDIO");
  });
});

describe("downloadSongs onSongEvent", () => {
  let dir: string;
  let wavPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-progress-"));
    wavPath = join(dir, "_singles", "Lone Trail.wav");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function collector() {
    const events: SongEvent[] = [];
    const onSongEvent = (event: SongEvent) => events.push(event);
    return { events, onSongEvent };
  }

  /** Compact shape: "download" | "progress:2/5" | "failed:boom" */
  function shape(events: SongEvent[]): string[] {
    return events.map((e) =>
      e.type === "progress"
        ? `progress:${e.received}/${e.total ?? "?"}`
        : e.error
          ? `${e.phase}:${e.error}`
          : e.phase,
    );
  }

  it("wav success: download → progress* → done, progress cumulative with total", async () => {
    const { fetchImpl } = capturingFetch(() =>
      chunkedResponse(["AU", "DIO"], { headers: { "content-length": "5" } }),
    );
    const { events, onSongEvent } = collector();
    const results = await downloadSongs([singleSong], { dir, fetchImpl, onSongEvent });
    expect(results[0]!.status).toBe("downloaded");
    expect(shape(events)).toEqual(["download", "progress:2/5", "progress:5/5", "done"]);
    expect(events.every((e) => e.song.cid === "101")).toBe(true);
  });

  it("wav failure: download → failed with the HTTP error string", async () => {
    const { fetchImpl } = capturingFetch(() => new Response("nope", { status: 404 }));
    const { events, onSongEvent } = collector();
    const results = await downloadSongs([singleSong], { dir, fetchImpl, onSongEvent });
    expect(results[0]!.status).toBe("failed");
    expect(events[0]).toEqual({ type: "phase", song: singleSong, phase: "download" });
    const last = events[events.length - 1]!;
    expect(last).toMatchObject({ type: "phase", phase: "failed" });
    expect(last.type === "phase" && last.error).toContain("HTTP 404");
  });

  it("flac success: download → progress* → convert → done", async () => {
    const { fetchImpl } = capturingFetch(() =>
      chunkedResponse(["AUDIO"], { headers: { "content-length": "5" } }),
    );
    const { events, onSongEvent } = collector();
    const { spawnImpl } = scriptedSpawn(0);
    const results = await downloadSongs([singleSong], {
      dir,
      fetchImpl,
      onSongEvent,
      ffmpeg: "ffmpeg",
      spawnImpl,
    });
    expect(results[0]!.status).toBe("downloaded");
    expect(shape(events)).toEqual(["download", "progress:5/5", "convert", "done"]);
  });

  it("flac conversion failure: …→ convert → failed with the ffmpeg error", async () => {
    const { fetchImpl } = capturingFetch(() =>
      chunkedResponse(["AUDIO"], { headers: { "content-length": "5" } }),
    );
    const { events, onSongEvent } = collector();
    const { spawnImpl } = scriptedSpawn(1, "encoder exploded");
    const results = await downloadSongs([singleSong], {
      dir,
      fetchImpl,
      onSongEvent,
      ffmpeg: "ffmpeg",
      spawnImpl,
    });
    expect(results[0]!.status).toBe("failed");
    expect(shape(events)).toEqual([
      "download",
      "progress:5/5",
      "convert",
      "failed:ffmpeg exited 1: encoder exploded",
    ]);
  });

  it("skip (target exists, no force) emits only done and never fetches", async () => {
    mkdirSync(join(dir, "_singles"), { recursive: true });
    writeFileSync(wavPath, "OLD");
    const { fetchImpl, calls } = capturingFetch(() => {
      throw new Error("must not fetch");
    });
    const { events, onSongEvent } = collector();
    const results = await downloadSongs([singleSong], { dir, fetchImpl, onSongEvent });
    expect(results[0]!.status).toBe("skipped");
    expect(calls).toEqual([]);
    expect(shape(events)).toEqual(["done"]);
  });
});
