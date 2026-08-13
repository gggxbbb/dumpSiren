import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  downloadSongs,
  type DownloadEvents,
  type DownloadResult,
  type SpawnResult,
} from "../../src/download/downloader.js";
import type { LibraryRow } from "../../src/types.js";

const albumSong: LibraryRow = {
  cid: "100",
  name: "毛茸茸大决战！",
  artists: ["MSR"],
  albumCid: "A1",
  albumName: "Fluffy OST",
  trackNumber: 3,
  sourceUrl: "https://cdn.example.com/audio/s100.wav",
  lyricUrl: null,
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

const encode = (text: string) => new TextEncoder().encode(text);

/** 200 response streaming the body in fixed chunks, with a known total. */
function chunkedOk(chunks: string[]): () => Response {
  return () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encode(chunk));
        controller.close();
      },
    });
    const total = chunks.reduce((n, chunk) => n + encode(chunk).byteLength, 0);
    return new Response(stream, {
      status: 200,
      headers: { "content-length": String(total) },
    });
  };
}

/** 200 response without a Content-Length header — total unknown. */
function unknownLengthOk(chunks: string[]): () => Response {
  return () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encode(chunk));
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  };
}

/** 206 partial response: body delivered in chunks, total via Content-Range. */
function chunked206(chunks: string[], from: number, total: number): () => Response {
  return () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encode(chunk));
        controller.close();
      },
    });
    const remaining = chunks.reduce((n, chunk) => n + encode(chunk).byteLength, 0);
    return new Response(stream, {
      status: 206,
      headers: {
        "content-length": String(remaining),
        "content-range": `bytes ${from}-${total - 1}/${total}`,
      },
    });
  };
}

/** Scripted fetch: url → Response factory. */
function scriptedFetch(handlers: Record<string, () => Response>) {
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const handler = handlers[String(input)];
    if (!handler) return new Response("not found", { status: 404 });
    return handler();
  }) as typeof fetch;
  return { fetchImpl };
}

interface StartCall {
  cid: string;
  index: number;
  total: number;
}

interface ProgressCall {
  cid: string;
  received: number;
  totalBytes: number | null;
}

interface DoneCall {
  result: DownloadResult;
  index: number;
  total: number;
}

/** Event recorder: per-callback arrays plus a global sequence log. */
function recordEvents() {
  const starts: StartCall[] = [];
  const progress: ProgressCall[] = [];
  const dones: DoneCall[] = [];
  const sequence: string[] = [];
  const events: DownloadEvents = {
    onSongStart: (song, index, total) => {
      starts.push({ cid: song.cid, index, total });
      sequence.push(`start:${song.cid}`);
    },
    onProgress: (song, received, totalBytes) => {
      progress.push({ cid: song.cid, received, totalBytes });
      sequence.push(`progress:${song.cid}`);
    },
    onSongDone: (result, index, total) => {
      dones.push({ result, index, total });
      sequence.push(`done:${result.cid}:${result.status}`);
    },
  };
  return { events, starts, progress, dones, sequence };
}

describe("downloadSongs events (ADR-0005)", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-events-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("fires start → progress×N → done with byte-accurate, monotonic progress", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": chunkedOk(["AAA", "BB", "C"]),
    });
    const rec = recordEvents();
    const results = await downloadSongs([singleSong], { dir, fetchImpl, events: rec.events });

    expect(results[0]!.status).toBe("downloaded");
    expect(rec.starts).toEqual([{ cid: "101", index: 0, total: 1 }]);
    expect(rec.dones).toEqual([
      { result: results[0], index: 0, total: 1 },
    ]);
    // one progress event per written chunk — the count varies with runtime
    // chunking (Readable.fromWeb may coalesce), so assert the invariant:
    // start first, ≥1 progress, done last, bytes monotonic up to the total.
    expect(rec.sequence[0]).toBe("start:101");
    expect(rec.sequence.at(-1)).toBe("done:101:downloaded");
    for (const step of rec.sequence.slice(1, -1)) expect(step).toBe("progress:101");
    // cumulative, monotonically increasing, final === total === bytes on disk
    expect(rec.progress.length).toBeGreaterThan(0);
    expect(rec.progress.at(-1)!.received).toBe(6);
    expect(rec.progress.every((p) => p.totalBytes === 6)).toBe(true);
    for (let i = 1; i < rec.progress.length; i++) {
      expect(rec.progress[i]!.received).toBeGreaterThan(rec.progress[i - 1]!.received);
    }
  });

  it("orders events across a batch: failed songs still fire onSongDone", async () => {
    const { fetchImpl } = scriptedFetch({
      // s100.wav unhandled → 404 → failed
      "https://cdn.example.com/audio/s101.wav": chunkedOk(["AUDIO"]),
    });
    const rec = recordEvents();
    const results = await downloadSongs([albumSong, singleSong], {
      dir,
      fetchImpl,
      events: rec.events,
    });

    expect(results[0]!.status).toBe("failed");
    expect(results[1]!.status).toBe("downloaded");
    expect(rec.starts).toEqual([
      { cid: "100", index: 0, total: 2 },
      { cid: "101", index: 1, total: 2 },
    ]);
    expect(rec.dones.map((d) => [d.result.status, d.index, d.total])).toEqual([
      ["failed", 0, 2],
      ["downloaded", 1, 2],
    ]);
    expect(rec.sequence).toEqual([
      "start:100",
      "done:100:failed",
      "start:101",
      "progress:101",
      "done:101:downloaded",
    ]);
  });

  it("fires start/done for skipped songs without any progress events", async () => {
    const target = join(dir, "_singles", "Lone Trail.wav");
    mkdirSync(join(dir, "_singles"), { recursive: true });
    writeFileSync(target, "OLD");
    const { fetchImpl } = scriptedFetch({});
    const rec = recordEvents();
    const results = await downloadSongs([singleSong], { dir, fetchImpl, events: rec.events });

    expect(results[0]!.status).toBe("skipped");
    expect(rec.starts).toEqual([{ cid: "101", index: 0, total: 1 }]);
    expect(rec.dones).toEqual([{ result: results[0], index: 0, total: 1 }]);
    expect(rec.progress).toEqual([]);
  });

  it("resumes reporting from the part's landed bytes, total from Content-Range", async () => {
    const FULL = "RIFF....WAVEfmt fake-payload-0123456789ABCDEF"; // 45 bytes
    const HEAD = FULL.slice(0, 10);
    const REST = FULL.slice(10);
    const part = join(dir, "_singles", "Lone Trail.wav.part");
    mkdirSync(join(dir, "_singles"), { recursive: true });
    writeFileSync(part, HEAD);
    writeFileSync(`${part}.json`, JSON.stringify({ url: singleSong.sourceUrl, size: FULL.length }));

    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": chunked206(
        [REST.slice(0, 20), REST.slice(20)],
        HEAD.length,
        FULL.length,
      ),
    });
    const rec = recordEvents();
    const results = await downloadSongs([singleSong], { dir, fetchImpl, events: rec.events });

    expect(results[0]!.status).toBe("downloaded");
    // received starts from the resumed prefix, never below the part size
    expect(rec.progress.length).toBeGreaterThan(0);
    expect(rec.progress.at(-1)!.received).toBe(FULL.length);
    expect(rec.progress.every((p) => p.totalBytes === FULL.length)).toBe(true);
    for (const p of rec.progress) expect(p.received).toBeGreaterThanOrEqual(HEAD.length);
  });

  it("reports totalBytes null when the server sends no Content-Length", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": unknownLengthOk(["AAA", "BB"]),
    });
    const rec = recordEvents();
    const results = await downloadSongs([singleSong], { dir, fetchImpl, events: rec.events });

    expect(results[0]!.status).toBe("downloaded");
    expect(rec.progress.length).toBeGreaterThan(0);
    expect(rec.progress.at(-1)!.received).toBe(5); // "AAA" + "BB" landed
    expect(rec.progress.every((p) => p.totalBytes === null)).toBe(true);
  });

  it("flac path: byte events cover the wav fetch only — never the ffmpeg wait", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": chunkedOk(["WAV1", "WAV2"]),
    });
    const rec = recordEvents();
    const order: string[] = [];
    const spawnImpl = async (_command: string, args: readonly string[]): Promise<SpawnResult> => {
      order.push("spawn");
      writeFileSync(args[args.length - 1]!, "FAKEFLAC");
      return { code: 0, stderr: "" };
    };
    const wrapped: DownloadEvents = {
      ...rec.events,
      onProgress: (song, received, totalBytes) => {
        order.push("progress");
        rec.events.onProgress?.(song, received, totalBytes);
      },
    };
    const results = await downloadSongs([singleSong], {
      dir,
      ffmpeg: "/fake/ffmpeg",
      fetchImpl,
      spawnImpl,
      events: wrapped,
    });

    expect(results[0]!.status).toBe("downloaded");
    expect(rec.progress.length).toBeGreaterThan(0);
    expect(rec.progress.at(-1)!.received).toBe(8);
    expect(rec.progress.every((p) => p.totalBytes === 8)).toBe(true);
    // every byte event happened before ffmpeg started; nothing faked after
    expect(order.at(-1)).toBe("spawn");
    expect(order.lastIndexOf("progress")).toBeLessThan(order.indexOf("spawn"));
  });
});
