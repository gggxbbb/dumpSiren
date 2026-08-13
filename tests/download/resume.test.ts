import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { downloadSongs, type SpawnResult } from "../../src/download/downloader.js";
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
  sizeBytes: null,
};

const FULL = "RIFF....WAVEfmt fake-payload-0123456789ABCDEF";
const HEAD = FULL.slice(0, 10);

interface FetchCall {
  url: string;
  range: string | null;
}

/** Scripted fetch recording the outgoing Range header of every call. */
function capturingFetch(handler: (url: string) => Response) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, range: new Headers(init?.headers).get("range") });
    return handler(url);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/**
 * A response whose body delivers `head`, then dies mid-stream. The error is
 * gated on the head bytes being durably on disk (observed via statSync) —
 * deterministic, no wall-clock timers.
 */
function truncatedResponse(head: string, totalLength: number, partPath: string): Response {
  const body = new TextEncoder().encode(head);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(body);
    },
    async pull(controller) {
      for (;;) {
        let size = 0;
        try {
          size = statSync(partPath).size;
        } catch {
          // part file not open yet
        }
        if (size >= body.length) {
          controller.error(new Error("network boom"));
          return;
        }
        const { promise, resolve } = Promise.withResolvers<void>();
        setImmediate(resolve);
        await promise;
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-length": String(totalLength) },
  });
}

function partial206(body: string, from: number, total: number): Response {
  return new Response(body, {
    status: 206,
    headers: {
      "content-length": String(body.length),
      "content-range": `bytes ${from}-${total - 1}/${total}`,
    },
  });
}

interface SpawnCall {
  command: string;
  args: string[];
}

/** Scripted ffmpeg (exitCode 0 writes a fake .flac to the output argv). */
function scriptedSpawn(exitCode: number, stderr = "") {
  const calls: SpawnCall[] = [];
  const spawnImpl = async (command: string, args: readonly string[]): Promise<SpawnResult> => {
    calls.push({ command, args: [...args] });
    if (exitCode === 0) writeFileSync(args[args.length - 1]!, "FAKEFLAC");
    return { code: exitCode, stderr };
  };
  return { spawnImpl, calls };
}

describe("resumable downloads (ticket 09)", () => {
  let dir: string;
  let finalWav: string;
  let finalFlac: string;
  let part: string;
  let control: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-resume-"));
    finalWav = join(dir, "_singles", "Lone Trail.wav");
    finalFlac = join(dir, "_singles", "Lone Trail.flac");
    part = `${finalWav}.part`;
    control = `${part}.json`;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function seedPart(contents: string, size: number | null, url = singleSong.sourceUrl!) {
    mkdirSync(join(dir, "_singles"), { recursive: true });
    writeFileSync(part, contents);
    writeFileSync(control, JSON.stringify({ url, size }));
  }

  it("an interrupted download leaves .part + .part.json and nothing at the final path", async () => {
    const { fetchImpl } = capturingFetch(() => truncatedResponse(HEAD, FULL.length, part));
    const results = await downloadSongs([singleSong], { dir, fetchImpl });
    expect(results[0]!.status).toBe("failed");
    expect(results[0]!.error).toContain("network boom");
    expect(existsSync(finalWav)).toBe(false);
    expect(existsSync(part)).toBe(true);
    expect(JSON.parse(readFileSync(control, "utf8"))).toEqual({
      url: singleSong.sourceUrl,
      size: FULL.length,
    });
    expect(readFileSync(part, "utf8")).toBe(HEAD);
  });

  it("a restarted run resumes with Range, appends on 206, finalizes and cleans up", async () => {
    const { fetchImpl: first } = capturingFetch(() => truncatedResponse(HEAD, FULL.length, part));
    await downloadSongs([singleSong], { dir, fetchImpl: first });
    const partialSize = readFileSync(part, "utf8").length;

    const { fetchImpl, calls } = capturingFetch(() =>
      partial206(FULL.slice(partialSize), partialSize, FULL.length),
    );
    const results = await downloadSongs([singleSong], { dir, fetchImpl });
    expect(results).toEqual([{ cid: "101", path: finalWav, status: "downloaded" }]);
    expect(calls).toEqual([{ url: singleSong.sourceUrl, range: `bytes=${partialSize}-` }]);
    expect(readFileSync(finalWav, "utf8")).toBe(FULL);
    expect(existsSync(part)).toBe(false);
    expect(existsSync(control)).toBe(false);
  });

  it("a 200 answer to the resume request (range ignored) restarts from zero", async () => {
    seedPart("STALEBYTES", FULL.length);
    const { fetchImpl, calls } = capturingFetch(() => new Response(FULL, { status: 200 }));
    const results = await downloadSongs([singleSong], { dir, fetchImpl });
    expect(results[0]!.status).toBe("downloaded");
    expect(calls[0]!.range).toBe("bytes=10-");
    // no stale prefix, exactly the fresh body
    expect(readFileSync(finalWav, "utf8")).toBe(FULL);
    expect(existsSync(part)).toBe(false);
    expect(existsSync(control)).toBe(false);
  });

  it("a control-file URL mismatch discards the partial and starts fresh", async () => {
    seedPart("STALE", 5, "https://cdn.example.com/audio/superseded.wav");
    const { fetchImpl, calls } = capturingFetch(() => new Response(FULL, { status: 200 }));
    const results = await downloadSongs([singleSong], { dir, fetchImpl });
    expect(results[0]!.status).toBe("downloaded");
    expect(calls).toEqual([{ url: singleSong.sourceUrl, range: null }]);
    expect(readFileSync(finalWav, "utf8")).toBe(FULL);
    expect(existsSync(part)).toBe(false);
    expect(existsSync(control)).toBe(false);
  });

  it("a 206 whose Content-Range total contradicts the control size discards and restarts", async () => {
    seedPart(HEAD, 999);
    let n = 0;
    const { fetchImpl, calls } = capturingFetch(() => {
      n += 1;
      return n === 1
        ? partial206(FULL.slice(10), 10, FULL.length) // total FULL.length ≠ recorded 999
        : new Response(FULL, { status: 200 });
    });
    const results = await downloadSongs([singleSong], { dir, fetchImpl });
    expect(results[0]!.status).toBe("downloaded");
    expect(calls).toEqual([
      { url: singleSong.sourceUrl, range: "bytes=10-" },
      { url: singleSong.sourceUrl, range: null },
    ]);
    expect(readFileSync(finalWav, "utf8")).toBe(FULL);
    expect(existsSync(part)).toBe(false);
    expect(existsSync(control)).toBe(false);
  });

  it("a stray .part without a control file is discarded and restarted", async () => {
    mkdirSync(join(dir, "_singles"), { recursive: true });
    writeFileSync(part, "STALE");
    const { fetchImpl, calls } = capturingFetch(() => new Response(FULL, { status: 200 }));
    const results = await downloadSongs([singleSong], { dir, fetchImpl });
    expect(results[0]!.status).toBe("downloaded");
    expect(calls).toEqual([{ url: singleSong.sourceUrl, range: null }]);
    expect(readFileSync(finalWav, "utf8")).toBe(FULL);
    expect(existsSync(part)).toBe(false);
  });

  it("skip-existing wins: a present final file is skipped even with a stray .part", async () => {
    seedPart("STALE", 5);
    writeFileSync(finalWav, "OLD");
    const { fetchImpl, calls } = capturingFetch(() => {
      throw new Error("must not fetch");
    });
    const results = await downloadSongs([singleSong], { dir, fetchImpl });
    expect(results).toEqual([{ cid: "101", path: finalWav, status: "skipped" }]);
    expect(calls).toEqual([]);
    expect(readFileSync(finalWav, "utf8")).toBe("OLD");
    // the stray .part is left for the user
    expect(readFileSync(part, "utf8")).toBe("STALE");
  });

  it("--force ignores the final file but still resumes a live .part", async () => {
    seedPart(HEAD, FULL.length);
    writeFileSync(finalWav, "OLD");
    const { fetchImpl, calls } = capturingFetch(() =>
      partial206(FULL.slice(HEAD.length), HEAD.length, FULL.length),
    );
    const results = await downloadSongs([singleSong], { dir, force: true, fetchImpl });
    expect(results[0]!.status).toBe("downloaded");
    expect(calls).toEqual([{ url: singleSong.sourceUrl, range: `bytes=${HEAD.length}-` }]);
    expect(readFileSync(finalWav, "utf8")).toBe(FULL);
    expect(existsSync(part)).toBe(false);
    expect(existsSync(control)).toBe(false);
  });

  describe("FLAC mode", () => {
    it("a complete .part skips the fetch entirely and goes straight to ffmpeg", async () => {
      seedPart(FULL, FULL.length);
      const { fetchImpl, calls } = capturingFetch(() => {
        throw new Error("must not fetch");
      });
      const { spawnImpl, calls: spawns } = scriptedSpawn(0);
      const results = await downloadSongs([singleSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl,
        spawnImpl,
      });
      expect(results).toEqual([{ cid: "101", path: finalFlac, status: "downloaded" }]);
      expect(calls).toEqual([]);
      expect(spawns).toHaveLength(1);
      const { args } = spawns[0]!;
      expect(args[args.indexOf("-i") + 1]).toBe(part);
      expect(readFileSync(finalFlac, "utf8")).toBe("FAKEFLAC");
      expect(existsSync(part)).toBe(false);
      expect(existsSync(control)).toBe(false);
    });

    it("a failed conversion leaves the complete .part; a rerun converts without fetching", async () => {
      seedPart(FULL, FULL.length);
      const { fetchImpl: firstFetch } = capturingFetch(() => {
        throw new Error("must not fetch");
      });
      const { spawnImpl: failingSpawn } = scriptedSpawn(1, "Conversion failed!");
      const first = await downloadSongs([singleSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl: firstFetch,
        spawnImpl: failingSpawn,
      });
      expect(first[0]!.status).toBe("failed");
      expect(first[0]!.error).toContain("ffmpeg exited 1");
      expect(existsSync(part)).toBe(true);
      expect(existsSync(control)).toBe(true);
      expect(existsSync(finalFlac)).toBe(false);

      const { fetchImpl, calls } = capturingFetch(() => {
        throw new Error("must not fetch");
      });
      const { spawnImpl, calls: spawns } = scriptedSpawn(0);
      const second = await downloadSongs([singleSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl,
        spawnImpl,
      });
      expect(second).toEqual([{ cid: "101", path: finalFlac, status: "downloaded" }]);
      expect(calls).toEqual([]);
      expect(spawns).toHaveLength(1);
      expect(existsSync(part)).toBe(false);
      expect(existsSync(control)).toBe(false);
    });

    it("an interrupted FLAC download resumes the wav .part via Range, then converts", async () => {
      const { fetchImpl: first } = capturingFetch(() => truncatedResponse(HEAD, FULL.length, part));
      const { spawnImpl: firstSpawn, calls: firstSpawns } = scriptedSpawn(0);
      const failed = await downloadSongs([singleSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl: first,
        spawnImpl: firstSpawn,
      });
      expect(failed[0]!.status).toBe("failed");
      expect(firstSpawns).toHaveLength(0);

      const partialSize = readFileSync(part, "utf8").length;
      const { fetchImpl, calls } = capturingFetch(() =>
        partial206(FULL.slice(partialSize), partialSize, FULL.length),
      );
      const { spawnImpl, calls: spawns } = scriptedSpawn(0);
      const results = await downloadSongs([singleSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl,
        spawnImpl,
      });
      expect(results).toEqual([{ cid: "101", path: finalFlac, status: "downloaded" }]);
      expect(calls).toEqual([{ url: singleSong.sourceUrl, range: `bytes=${partialSize}-` }]);
      expect(spawns).toHaveLength(1);
      expect(spawns[0]!.args[spawns[0]!.args.indexOf("-i") + 1]).toBe(part);
      expect(existsSync(part)).toBe(false);
      expect(existsSync(control)).toBe(false);
    });
  });
});
