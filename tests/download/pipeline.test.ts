import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { downloadSongs, type SpawnResult } from "../../src/download/downloader.js";
import { resolveFfmpeg } from "../../src/download/ffmpeg.js";
import type { LibraryRow } from "../../src/types.js";

const albumSong: LibraryRow = {
  cid: "100",
  name: "毛茸茸大决战！",
  artists: ["MSR", "Obadiah"],
  albumCid: "A1",
  albumName: "Fluffy OST",
  trackNumber: 3,
  sourceUrl: "https://cdn.example.com/audio/s100.wav",
  lyricUrl: "https://cdn.example.com/audio/s100.lrc",
  hasMv: false,
  sizeBytes: null,
};

const albumSong2: LibraryRow = {
  cid: "101",
  name: "Second Track",
  artists: ["MSR"],
  albumCid: "A1",
  albumName: "Fluffy OST",
  trackNumber: 4,
  sourceUrl: "https://cdn.example.com/audio/s101.wav",
  lyricUrl: null,
  hasMv: false,
  sizeBytes: null,
};

const singleSong: LibraryRow = {
  cid: "102",
  name: "Lone Trail",
  artists: ["MSR"],
  albumCid: null,
  albumName: null,
  trackNumber: null,
  sourceUrl: "https://cdn.example.com/audio/s102.wav",
  lyricUrl: null,
  hasMv: false,
  sizeBytes: null,
};

const WAV_URLS = [
  "https://cdn.example.com/audio/s100.wav",
  "https://cdn.example.com/audio/s101.wav",
  "https://cdn.example.com/audio/s102.wav",
] as const;
const LRC_URL = "https://cdn.example.com/audio/s100.lrc";
const COVER_URL = "https://cdn.example.com/covers/a1.jpg";
const COVER_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x01]);

/** Scripted fetch: url → Response factory; tracks call count per URL. */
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

const ok = (body: string | Uint8Array) => () => new Response(body, { status: 200 });

const coverUrlFor = (song: LibraryRow) => (song.albumCid ? COVER_URL : null);

interface SpawnCall {
  command: string;
  args: string[];
}

/**
 * Scripted ffmpeg: records every invocation and writes a fake .flac to the
 * output path (last argv element). exitCode controls the process result.
 */
function scriptedSpawn(exitCode: number, stderr = "") {
  const calls: SpawnCall[] = [];
  const spawnImpl = async (command: string, args: readonly string[]): Promise<SpawnResult> => {
    calls.push({ command, args: [...args] });
    if (exitCode === 0) writeFileSync(args[args.length - 1]!, "FAKEFLAC");
    return { code: exitCode, stderr };
  };
  return { spawnImpl, calls };
}

describe("download pipeline (ADR-0004)", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-pipe-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  describe("FLAC path (ffmpeg set)", () => {
    it("converts to .flac with metadata, attached cover, and cleans the temp wav", async () => {
      const { fetchImpl } = scriptedFetch({
        [WAV_URLS[0]]: ok("WAVBYTES"),
        [LRC_URL]: ok("[00:00] lyric"),
        [COVER_URL]: ok(COVER_BYTES),
      });
      const { spawnImpl, calls } = scriptedSpawn(0);
      const results = await downloadSongs([albumSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl,
        spawnImpl,
        coverUrlFor,
      });
      const flacPath = join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.flac");
      expect(results).toEqual([{ cid: "100", path: flacPath, status: "downloaded" }]);
      expect(readFileSync(flacPath, "utf8")).toBe("FAKEFLAC");
      // .part pair removed after successful conversion (ticket 09)
      expect(existsSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.wav.part"))).toBe(false);
      expect(existsSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.wav.part.json"))).toBe(false);

      expect(calls).toHaveLength(1);
      const { command, args } = calls[0]!;
      expect(command).toBe("/fake/ffmpeg");
      const input = args[args.indexOf("-i") + 1]!;
      expect(input.endsWith(".wav.part")).toBe(true);
      // cover attached as picture: second -i + mapping/disposition flags
      const coverInput = args[args.lastIndexOf("-i") + 1]!;
      expect(coverInput).toBe(join(dir, "Fluffy OST", "cover.jpg"));
      expect(args).toContain("-map");
      expect(args).toContain("0:a");
      expect(args).toContain("1");
      expect(args).toContain("-c:v");
      expect(args).toContain("copy");
      expect(args).toContain("-disposition:v:0");
      expect(args).toContain("attached_pic");
      expect(args).toContain("-c:a");
      expect(args).toContain("flac");
      // Vorbis comments
      const metadata = args.reduce<string[]>((acc, arg, i) => {
        if (arg === "-metadata") acc.push(args[i + 1]!);
        return acc;
      }, []);
      expect(metadata).toContain("title=毛茸茸大决战！");
      expect(metadata).toContain("artist=MSR;Obadiah");
      expect(metadata).toContain("album=Fluffy OST");
      expect(metadata).toContain("track=3");
      expect(metadata).toContain("lyrics=[00:00] lyric");
      expect(args[args.length - 1]).toBe(flacPath);
      // sidecars/aux on the FLAC path: .lrc sidecar + cover file
      expect(readFileSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.lrc"), "utf8")).toBe(
        "[00:00] lyric",
      );
      expect(readFileSync(join(dir, "Fluffy OST", "cover.jpg"))).toEqual(Buffer.from(COVER_BYTES));
    });

    it("omits lyrics/album/track metadata and picture mapping when absent", async () => {
      const { fetchImpl } = scriptedFetch({ [WAV_URLS[2]]: ok("WAVBYTES") });
      const { spawnImpl, calls } = scriptedSpawn(0);
      const results = await downloadSongs([singleSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl,
        spawnImpl,
        coverUrlFor,
      });
      expect(results[0]!.status).toBe("downloaded");
      const { args } = calls[0]!;
      const metadata = args.reduce<string[]>((acc, arg, i) => {
        if (arg === "-metadata") acc.push(args[i + 1]!);
        return acc;
      }, []);
      expect(metadata).toEqual(["title=Lone Trail", "artist=MSR"]);
      expect(args).not.toContain("attached_pic");
      // singles never do cover work
      expect(existsSync(join(dir, "_singles", "cover.jpg"))).toBe(false);
    });

    it("marks the song failed with the stderr tail on ffmpeg exit 1 and continues the batch", async () => {
      const { fetchImpl } = scriptedFetch({
        [WAV_URLS[0]]: ok("WAVBYTES"),
        [WAV_URLS[1]]: ok("WAVBYTES2"),
      });
      let n = 0;
      const calls: SpawnCall[] = [];
      const spawnImpl = async (command: string, args: readonly string[]): Promise<SpawnResult> => {
        calls.push({ command, args: [...args] });
        n += 1;
        if (n === 1) return { code: 1, stderr: "some banner\nConversion failed!" };
        writeFileSync(args[args.length - 1]!, "FAKEFLAC");
        return { code: 0, stderr: "" };
      };
      const results = await downloadSongs([albumSong, albumSong2], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl,
        spawnImpl,
      });
      expect(results[0]!.status).toBe("failed");
      expect(results[0]!.cid).toBe("100");
      expect(results[0]!.error).toContain("ffmpeg exited 1");
      expect(results[0]!.error).toContain("Conversion failed!");
      // completed .part kept for the next run (ticket 09), no partial .flac left behind
      expect(existsSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.wav.part"))).toBe(true);
      expect(existsSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.wav.part.json"))).toBe(true);
      expect(existsSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.flac"))).toBe(false);
      // batch continues
      expect(results[1]!.status).toBe("downloaded");
      expect(results[1]!.path).toBe(join(dir, "Fluffy OST", "04 - Second Track.flac"));
      expect(calls).toHaveLength(2);
    });

    it("survives cover and lyric failures (no picture mapping, still downloaded)", async () => {
      const { fetchImpl } = scriptedFetch({
        [WAV_URLS[0]]: ok("WAVBYTES"),
        // lyric and cover unhandled → 404
      });
      const { spawnImpl, calls } = scriptedSpawn(0);
      const results = await downloadSongs([albumSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl,
        spawnImpl,
        coverUrlFor,
      });
      expect(results[0]!.status).toBe("downloaded");
      const { args } = calls[0]!;
      expect(args).not.toContain("attached_pic");
      const metadata = args.reduce<string[]>((acc, arg, i) => {
        if (arg === "-metadata") acc.push(args[i + 1]!);
        return acc;
      }, []);
      expect(metadata.some((m) => m.startsWith("lyrics="))).toBe(false);
      expect(existsSync(join(dir, "Fluffy OST", "cover.jpg"))).toBe(false);
    });
  });

  describe("wav fallback path (no ffmpeg)", () => {
    it("lands the wav bit-identical with a JSON sidecar and the album cover", async () => {
      const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0xff, 0x10, 0x80]);
      const { fetchImpl } = scriptedFetch({
        [WAV_URLS[0]]: ok(wavBytes),
        [LRC_URL]: ok("[00:00] lyric"),
        [COVER_URL]: ok(COVER_BYTES),
      });
      const results = await downloadSongs([albumSong], { dir, fetchImpl, coverUrlFor });
      const wavPath = join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.wav");
      expect(results).toEqual([{ cid: "100", path: wavPath, status: "downloaded" }]);
      expect(readFileSync(wavPath)).toEqual(Buffer.from(wavBytes));
      expect(
        JSON.parse(readFileSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.json"), "utf8")),
      ).toEqual({
        cid: "100",
        name: "毛茸茸大决战！",
        artists: ["MSR", "Obadiah"],
        albumCid: "A1",
        albumName: "Fluffy OST",
        trackNumber: 3,
      });
      expect(readFileSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.lrc"), "utf8")).toBe(
        "[00:00] lyric",
      );
      expect(readFileSync(join(dir, "Fluffy OST", "cover.jpg"))).toEqual(Buffer.from(COVER_BYTES));
    });

    it("fetches the cover once for two songs of one album", async () => {
      const { fetchImpl, calls } = scriptedFetch({
        [WAV_URLS[0]]: ok("WAV1"),
        [WAV_URLS[1]]: ok("WAV2"),
        [COVER_URL]: ok(COVER_BYTES),
      });
      const results = await downloadSongs([albumSong, albumSong2], {
        dir,
        fetchImpl,
        coverUrlFor,
      });
      expect(results.every((r) => r.status === "downloaded")).toBe(true);
      expect(calls.filter((u) => u === COVER_URL)).toHaveLength(1);
      expect(existsSync(join(dir, "Fluffy OST", "cover.jpg"))).toBe(true);
    });

    it("skips the cover fetch when cover.jpg already exists", async () => {
      mkdirSync(join(dir, "Fluffy OST"), { recursive: true });
      writeFileSync(join(dir, "Fluffy OST", "cover.jpg"), "OLD");
      const { fetchImpl, calls } = scriptedFetch({ [WAV_URLS[0]]: ok("WAV1") });
      await downloadSongs([albumSong], { dir, fetchImpl, coverUrlFor });
      expect(calls).not.toContain(COVER_URL);
      expect(readFileSync(join(dir, "Fluffy OST", "cover.jpg"), "utf8")).toBe("OLD");
    });

    it("keeps the download downloaded when sidecar fetches fail", async () => {
      const { fetchImpl } = scriptedFetch({
        [WAV_URLS[0]]: ok("WAV1"),
        // lyric 404; cover handler throws
        [COVER_URL]: () => {
          throw new Error("network boom");
        },
      });
      const results = await downloadSongs([albumSong], { dir, fetchImpl, coverUrlFor });
      expect(results[0]!.status).toBe("downloaded");
      expect(existsSync(join(dir, "Fluffy OST", "cover.jpg"))).toBe(false);
      expect(existsSync(join(dir, "Fluffy OST", "03 - 毛茸茸大决战！.lrc"))).toBe(false);
    });
  });

  describe("interchangeable skip targets (ADR-0004)", () => {
    it("wav mode reports skipped when only the .flac exists", async () => {
      const flacPath = join(dir, "_singles", "Lone Trail.flac");
      mkdirSync(join(dir, "_singles"), { recursive: true });
      writeFileSync(flacPath, "FLAC");
      const { fetchImpl, calls } = scriptedFetch({});
      const results = await downloadSongs([singleSong], { dir, fetchImpl });
      expect(results).toEqual([{ cid: "102", path: flacPath, status: "skipped" }]);
      expect(calls).toEqual([]);
    });

    it("flac mode reports skipped when the .flac exists", async () => {
      const flacPath = join(dir, "_singles", "Lone Trail.flac");
      mkdirSync(join(dir, "_singles"), { recursive: true });
      writeFileSync(flacPath, "FLAC");
      const { fetchImpl, calls } = scriptedFetch({});
      const { spawnImpl, calls: spawns } = scriptedSpawn(0);
      const results = await downloadSongs([singleSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl,
        spawnImpl,
      });
      expect(results).toEqual([{ cid: "102", path: flacPath, status: "skipped" }]);
      expect(calls).toEqual([]);
      expect(spawns).toEqual([]);
    });

    it("flac mode reports skipped when only the .wav exists (interchangeable, ADR-0004)", async () => {
      mkdirSync(join(dir, "_singles"), { recursive: true });
      const wavPath = join(dir, "_singles", "Lone Trail.wav");
      writeFileSync(wavPath, "OLDWAV");
      const { fetchImpl } = scriptedFetch({ [WAV_URLS[2]]: ok("WAVBYTES") });
      const { spawnImpl } = scriptedSpawn(0);
      const results = await downloadSongs([singleSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        fetchImpl,
        spawnImpl,
      });
      expect(results[0]!.status).toBe("skipped");
      expect(results[0]!.path).toBe(wavPath);
    });

    it("flac mode with --force re-downloads and converts despite an existing .wav", async () => {
      mkdirSync(join(dir, "_singles"), { recursive: true });
      writeFileSync(join(dir, "_singles", "Lone Trail.wav"), "OLDWAV");
      const { fetchImpl } = scriptedFetch({ [WAV_URLS[2]]: ok("WAVBYTES") });
      const { spawnImpl } = scriptedSpawn(0);
      const results = await downloadSongs([singleSong], {
        dir,
        ffmpeg: "/fake/ffmpeg",
        force: true,
        fetchImpl,
        spawnImpl,
      });
      expect(results[0]!.status).toBe("downloaded");
      expect(results[0]!.path).toBe(join(dir, "_singles", "Lone Trail.flac"));
    });
  });

  describe("resolveFfmpeg", () => {
    it("rejects a bogus explicit --ffmpeg path", () => {
      expect(() => resolveFfmpeg(join(dir, "no-such-ffmpeg.exe"))).toThrow(/--ffmpeg/);
    });

    it("returns an existing explicit path unchanged", () => {
      const fake = join(dir, "ffmpeg.exe");
      writeFileSync(fake, "");
      expect(resolveFfmpeg(fake)).toBe(fake);
    });
  });
});
