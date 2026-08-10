import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { LibraryRow } from "../types.js";

/** Outcome of a single Song download attempt. */
export interface DownloadResult {
  cid: string;
  path: string;
  status: "downloaded" | "skipped" | "failed";
  error?: string;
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
 */
export function targetPath(song: LibraryRow, dir: string): string {
  const ext = song.sourceUrl ? extensionOf(song.sourceUrl) : ".bin";
  if (song.albumName) {
    const nn = String(song.trackNumber ?? 0).padStart(2, "0");
    return join(dir, sanitize(song.albumName), `${nn} - ${sanitize(song.name)}${ext}`);
  }
  return join(dir, "_singles", `${sanitize(song.name)}${ext}`);
}

async function streamToFile(response: Response, path: string): Promise<void> {
  if (!response.body) throw new Error("empty response body");
  mkdirSync(dirname(path), { recursive: true });
  await pipeline(Readable.fromWeb(response.body as WebReadableStream), createWriteStream(path));
}

async function downloadOne(
  song: LibraryRow,
  opts: { dir: string; force?: boolean; lyric?: boolean },
  fetchImpl: typeof fetch,
): Promise<DownloadResult> {
  const path = targetPath(song, opts.dir);
  if (!song.sourceUrl) {
    return { cid: song.cid, path, status: "failed", error: "no sourceUrl" };
  }
  if (!opts.force && existsSync(path)) {
    return { cid: song.cid, path, status: "skipped" };
  }
  try {
    const response = await fetchImpl(song.sourceUrl);
    if (!response.ok) {
      return { cid: song.cid, path, status: "failed", error: `HTTP ${response.status}` };
    }
    await streamToFile(response, path);
  } catch (err) {
    return { cid: song.cid, path, status: "failed", error: err instanceof Error ? err.message : String(err) };
  }
  // Lyric sidecar: best-effort after the audio lands; a failed lyric fetch
  // does not fail the song.
  if (song.lyricUrl && opts.lyric !== false) {
    try {
      const lyricResponse = await fetchImpl(song.lyricUrl);
      if (lyricResponse.ok) {
        const lrcPath = path.slice(0, path.length - extname(path).length) + ".lrc";
        await streamToFile(lyricResponse, lrcPath);
      }
    } catch {
      // ignore sidecar failures
    }
  }
  return { cid: song.cid, path, status: "downloaded" };
}

/**
 * Download Songs to disk through a hand-rolled concurrency pool (default 4,
 * same pattern as src/sync.ts). Existing files are skipped unless `force`;
 * per-Song failures are reported and never abort the remaining downloads.
 */
export async function downloadSongs(
  songs: readonly LibraryRow[],
  opts: {
    dir: string;
    force?: boolean;
    lyric?: boolean;
    fetchImpl?: typeof fetch;
    concurrency?: number;
  },
): Promise<DownloadResult[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const limit = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
  const results = new Array<DownloadResult>(songs.length);
  let next = 0;
  async function runner(): Promise<void> {
    while (next < songs.length) {
      const index = next;
      next += 1;
      results[index] = await downloadOne(songs[index]!, opts, fetchImpl);
    }
  }
  const runners: Promise<void>[] = [];
  for (let i = 0; i < Math.min(limit, songs.length); i++) runners.push(runner());
  await Promise.all(runners);
  return results;
}
