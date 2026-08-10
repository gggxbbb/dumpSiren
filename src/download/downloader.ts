import { spawn as nodeSpawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { pooled } from "../lib/pooled.js";
import type { LibraryRow, Store } from "../types.js";
import { controlPathFor, downloadToPart } from "./part.js";

/** Store-backed Album-cover resolver shared by the CLI and the server. */
export function coverUrlForStore(store: Store): (song: LibraryRow) => string | null {
  return (song) =>
    song.albumCid ? (store.getAlbum(song.albumCid)?.coverUrl ?? null) : null;
}

/** Outcome of a single Song download attempt. */
export interface DownloadResult {
  cid: string;
  path: string;
  status: "downloaded" | "skipped" | "failed";
  error?: string;
}

/** Result of one spawned process, used by the ffmpeg conversion step. */
export interface SpawnResult {
  code: number;
  stderr: string;
}

/**
 * Per-Song lifecycle observation (ticket clack-01): a download run emits
 * phase "download" → zero or more "progress" → (FLAC path) phase "convert" →
 * terminal phase "done"/"failed" (failed always carries error). A skipped
 * Song (target exists, no force) emits only "done". received is the .part
 * file's running total, so resume starts above zero; total is null when the
 * server does not advertise a length.
 */
export type SongEvent =
  | { type: "progress"; song: LibraryRow; received: number; total: number | null }
  | {
      type: "phase";
      song: LibraryRow;
      phase: "download" | "convert" | "done" | "failed";
      error?: string;
    };

/**
 * Process-spawning seam (ADR-0004): tests inject a scripted implementation so
 * no real ffmpeg is required. Defaults to node:child_process.spawn.
 */
export type SpawnImpl = (command: string, args: readonly string[]) => Promise<SpawnResult>;

/** Options accepted by downloadSongs. */
export interface DownloadOptions {
  dir: string;
  force?: boolean;
  lyric?: boolean;
  fetchImpl?: typeof fetch;
  concurrency?: number;
  /**
   * Explicit ffmpeg binary path. Set → FLAC conversion path; unset →
   * bit-identical wav + sidecar fallback. The downloader never resolves
   * ffmpeg itself; resolution happens in the CLI (ADR-0004).
   */
  ffmpeg?: string;
  /**
   * Resolves a Song's Album cover URL; undefined or null → no cover work.
   * Cover failures are never fatal.
   */
  coverUrlFor?: (song: LibraryRow) => string | null;
  spawnImpl?: SpawnImpl;
  /**
   * Observation hook for per-Song lifecycle events (ticket clack-01). Every
   * emission site null-checks: absent → zero overhead, zero behavior change.
   */
  onSongEvent?: (event: SongEvent) => void;
}

const DEFAULT_CONCURRENCY = 4;

function sanitize(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_");
}

/** Extension from the URL pathname, ".bin" when the URL has none. */
function extensionOf(url: string): string {
  try {
    return extname(new URL(url).pathname) || ".bin";
  } catch {
    return ".bin";
  }
}

/**
 * Layout (spec): album songs → `<dir>/<Album>/<NN> - <Name><ext>`;
 * album-less songs → `<dir>/_singles/<Name><ext>`. Names are sanitized.
 * format "wav" (default) keeps the source URL's extension; format "flac"
 * swaps in ".flac" for the ffmpeg-converted target (ADR-0004).
 */
export function targetPath(song: LibraryRow, dir: string, format: "wav" | "flac" = "wav"): string {
  const ext = format === "flac" ? ".flac" : song.sourceUrl ? extensionOf(song.sourceUrl) : ".bin";
  if (song.albumName) {
    const trackNo = String(song.trackNumber ?? 0).padStart(2, "0");
    return join(dir, sanitize(song.albumName), `${trackNo} - ${sanitize(song.name)}${ext}`);
  }
  return join(dir, "_singles", `${sanitize(song.name)}${ext}`);
}

/** Swap a file path's extension (e.g. ".wav" → ".json" sidecar). */
function withExtension(path: string, ext: string): string {
  return path.slice(0, path.length - extname(path).length) + ext;
}

async function streamToFile(response: Response, path: string): Promise<void> {
  if (!response.body) throw new Error("empty response body");
  mkdirSync(dirname(path), { recursive: true });
  await pipeline(Readable.fromWeb(response.body as WebReadableStream), createWriteStream(path));
}

/** Cover art extension from the URL, defaulting to ".jpg" (spec). */
function coverExtensionOf(url: string): string {
  try {
    return extname(new URL(url).pathname) || ".jpg";
  } catch {
    return ".jpg";
  }
}

/**
 * Ensure the Album's cover.<ext> exists in the Album directory: fetched once,
 * skipped when already present. Returns the on-disk cover path, or null when
 * no cover is available — every failure here is non-fatal by design.
 */
async function ensureCover(
  song: LibraryRow,
  albumDir: string,
  opts: DownloadOptions,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  if (!opts.coverUrlFor) return null;
  let url: string | null;
  try {
    url = opts.coverUrlFor(song);
  } catch {
    return null;
  }
  if (!url) return null;
  const coverPath = join(albumDir, `cover${coverExtensionOf(url)}`);
  if (existsSync(coverPath)) return coverPath;
  try {
    const response = await fetchImpl(url);
    if (!response.ok) return null;
    await streamToFile(response, coverPath);
    return coverPath;
  } catch {
    return null;
  }
}

/** Fetch lyric text for metadata/sidecars; null on any failure (non-fatal). */
async function fetchLyricText(
  song: LibraryRow,
  opts: DownloadOptions,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  if (!song.lyricUrl || opts.lyric === false) return null;
  try {
    const response = await fetchImpl(song.lyricUrl);
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

/** Write the same-basename .lrc sidecar; failures are ignored. */
async function writeLrcSidecar(songPath: string, lyric: string | null): Promise<void> {
  if (lyric === null) return;
  try {
    await writeFile(withExtension(songPath, ".lrc"), lyric);
  } catch {
    // sidecar failures never fail the download
  }
}

/** Per-Song metadata sidecar for the wav fallback path (ADR-0004). */
function sidecarMetadata(song: LibraryRow): Record<string, unknown> {
  return {
    cid: song.cid,
    name: song.name,
    artists: song.artists,
    albumCid: song.albumCid,
    albumName: song.albumName,
    trackNumber: song.trackNumber,
  };
}

/** ffmpeg argv for wav → FLAC with Vorbis comments and attached cover. */
function buildFfmpegArgs(
  input: string,
  output: string,
  song: LibraryRow,
  lyric: string | null,
  coverPath: string | null,
): string[] {
  const args: string[] = ["-y", "-i", input];
  if (coverPath) {
    args.push("-i", coverPath, "-map", "0:a", "-map", "1", "-c:v", "copy");
    args.push("-disposition:v:0", "attached_pic");
  }
  args.push("-c:a", "flac");
  args.push("-metadata", `title=${song.name}`);
  args.push("-metadata", `artist=${song.artists.join(";")}`);
  if (song.albumName) args.push("-metadata", `album=${song.albumName}`);
  if (song.trackNumber !== null) args.push("-metadata", `track=${song.trackNumber}`);
  if (lyric !== null) args.push("-metadata", `lyrics=${lyric}`);
  args.push(output);
  return args;
}

/** Default spawnImpl: run the binary, capture stderr, resolve on close. */
const nodeSpawnImpl: SpawnImpl = (command, args) =>
  new Promise<SpawnResult>((resolve, reject) => {
    const child = nodeSpawn(command, [...args], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });

/** Last ~400 chars of ffmpeg stderr — where the actual error line lives. */
function stderrTail(stderr: string): string {
  const tail = stderr.trimEnd().slice(-400).trim();
  return tail === "" ? "no stderr output" : tail;
}

/** FLAC path (opts.ffmpeg set): download wav to temp, convert with metadata. */
async function downloadOneFlac(
  song: LibraryRow,
  opts: DownloadOptions & { ffmpeg: string },
  fetchImpl: typeof fetch,
  coverFor: (song: LibraryRow, albumDir: string) => Promise<string | null>,
): Promise<DownloadResult> {
  const path = targetPath(song, opts.dir, "flac");
  const emit = opts.onSongEvent;
  if (!song.sourceUrl) {
    emit?.({ type: "phase", song, phase: "failed", error: "no sourceUrl" });
    return { cid: song.cid, path, status: "failed", error: "no sourceUrl" };
  }
  // .flac and .wav are interchangeable targets for the same Song (ADR-0004) —
  // symmetric with the wav-mode check; upgrading wav→flac is --force's job.
  const wavPath = targetPath(song, opts.dir, "wav");
  if (!opts.force && (existsSync(path) || existsSync(wavPath))) {
    emit?.({ type: "phase", song, phase: "done" });
    return { cid: song.cid, path: existsSync(path) ? path : wavPath, status: "skipped" };
  }
  // Ticket 09: the in-flight wav payload is `<wav target>.part` — one resume
  // mechanism for both formats. A complete pair (size === recorded size)
  // skips the fetch entirely and goes straight to conversion.
  const partPath = `${wavPath}.part`;
  emit?.({ type: "phase", song, phase: "download" });
  try {
    await downloadToPart(
      song.sourceUrl,
      partPath,
      fetchImpl,
      emit
        ? (received, total) => emit({ type: "progress", song, received, total })
        : undefined,
    );
  } catch (err) {
    // the partial .part + control file stay on disk for the next run
    const error = err instanceof Error ? err.message : String(err);
    emit?.({ type: "phase", song, phase: "failed", error });
    return { cid: song.cid, path, status: "failed", error };
  }
  // Auxiliary work is best-effort: lyrics and cover never fail the song.
  const lyric = await fetchLyricText(song, opts, fetchImpl);
  const coverPath = song.albumName ? await coverFor(song, dirname(path)) : null;
  const spawnImpl = opts.spawnImpl ?? nodeSpawnImpl;
  const args = buildFfmpegArgs(partPath, path, song, lyric, coverPath);
  emit?.({ type: "phase", song, phase: "convert" });
  let conversion: SpawnResult;
  try {
    conversion = await spawnImpl(opts.ffmpeg, args);
  } catch (err) {
    const error = `ffmpeg failed to start: ${err instanceof Error ? err.message : String(err)}`;
    emit?.({ type: "phase", song, phase: "failed", error });
    return { cid: song.cid, path, status: "failed", error };
  }
  if (conversion.code !== 0) {
    // The completed .part + control file stay: a rerun converts without
    // re-downloading. Only the half-written .flac output is removed.
    rmSync(path, { force: true });
    const error = `ffmpeg exited ${conversion.code}: ${stderrTail(conversion.stderr)}`;
    emit?.({ type: "phase", song, phase: "failed", error });
    return { cid: song.cid, path, status: "failed", error };
  }
  rmSync(partPath, { force: true });
  rmSync(controlPathFor(partPath), { force: true });
  await writeLrcSidecar(path, lyric);
  emit?.({ type: "phase", song, phase: "done" });
  return { cid: song.cid, path, status: "downloaded" };
}

/** Wav fallback path (no ffmpeg): bit-identical wav + sidecar metadata. */
async function downloadOneWav(
  song: LibraryRow,
  opts: DownloadOptions,
  fetchImpl: typeof fetch,
  coverFor: (song: LibraryRow, albumDir: string) => Promise<string | null>,
): Promise<DownloadResult> {
  const path = targetPath(song, opts.dir);
  const emit = opts.onSongEvent;
  if (!song.sourceUrl) {
    emit?.({ type: "phase", song, phase: "failed", error: "no sourceUrl" });
    return { cid: song.cid, path, status: "failed", error: "no sourceUrl" };
  }
  // .flac and .wav are interchangeable targets for the same Song (ADR-0004):
  // an existing FLAC conversion satisfies the wav-mode skip check too.
  const flacPath = targetPath(song, opts.dir, "flac");
  if (!opts.force && (existsSync(path) || existsSync(flacPath))) {
    emit?.({ type: "phase", song, phase: "done" });
    return { cid: song.cid, path: existsSync(path) ? path : flacPath, status: "skipped" };
  }
  emit?.({ type: "phase", song, phase: "download" });
  try {
    // Ticket 09: stream into `<final>.part`; the rename is the atomic
    // finalize, so the final filename only ever appears complete. A
    // mid-stream failure leaves .part + control for the next run and
    // nothing at the final path.
    const partPath = `${path}.part`;
    await downloadToPart(
      song.sourceUrl,
      partPath,
      fetchImpl,
      emit
        ? (received, total) => emit({ type: "progress", song, received, total })
        : undefined,
    );
    renameSync(partPath, path);
    rmSync(controlPathFor(partPath), { force: true });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    emit?.({ type: "phase", song, phase: "failed", error });
    return { cid: song.cid, path, status: "failed", error };
  }
  // All sidecars are best-effort; none of them may fail the download.
  const lyric = await fetchLyricText(song, opts, fetchImpl);
  await writeLrcSidecar(path, lyric);
  try {
    await writeFile(withExtension(path, ".json"), JSON.stringify(sidecarMetadata(song), null, 2));
  } catch {
    // sidecar failures never fail the download
  }
  if (song.albumName) await coverFor(song, dirname(path));
  emit?.({ type: "phase", song, phase: "done" });
  return { cid: song.cid, path, status: "downloaded" };
}

/**
 * Download Songs to disk through a hand-rolled concurrency pool (default 4,
 * same pattern as src/sync.ts). Existing files are skipped unless `force`;
 * per-Song failures are reported and never abort the remaining downloads.
 *
 * FLAC-preferred (ADR-0004): with `opts.ffmpeg` set, each Song's wav is
 * converted to FLAC with ffmpeg-written Vorbis comments and the Album cover
 * attached; without it, the wav lands bit-identical alongside JSON/.lrc
 * sidecars and the Album cover file.
 */
export async function downloadSongs(
  songs: readonly LibraryRow[],
  opts: DownloadOptions,
): Promise<DownloadResult[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const limit = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
  // One cover fetch per Album across the whole batch, even under concurrency.
  const coverInflight = new Map<string, Promise<string | null>>();
  const coverFor = (song: LibraryRow, albumDir: string): Promise<string | null> => {
    const key = song.albumCid ?? albumDir;
    const existing = coverInflight.get(key);
    if (existing) return existing;
    const pending = ensureCover(song, albumDir, opts, fetchImpl);
    coverInflight.set(key, pending);
    return pending;
  };
  const results = await pooled(songs, limit, (song) =>
    opts.ffmpeg
      ? downloadOneFlac(song, { ...opts, ffmpeg: opts.ffmpeg }, fetchImpl, coverFor)
      : downloadOneWav(song, opts, fetchImpl, coverFor),
  );
  return results;
}
