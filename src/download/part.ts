import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

/**
 * Resumable-download state machine (ticket 09), aria2-style. The in-flight
 * payload streams into `<part>` while a JSON control file at `<part>.json`
 * records { url, size } (the source URL and total Content-Length). A
 * restarted run finds the pair and resumes with a Range request — the SIREN
 * CDN answers those with 206.
 */

/** Control-file payload: source URL and total Content-Length of the payload. */
interface PartControl {
  url: string;
  size: number | null;
}

/** Control file path accompanying a .part file. */
export function controlPathFor(partPath: string): string {
  return `${partPath}.json`;
}

/** Parse and validate a control file; null when absent, unreadable, or malformed. */
function readControl(controlPath: string): PartControl | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(controlPath, "utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { url, size } = parsed as Record<string, unknown>;
  if (typeof url !== "string") return null;
  if (size !== null && typeof size !== "number") return null;
  return { url, size };
}

/** Total Content-Length of a (fresh, non-range) response; null when absent/garbage. */
function contentLengthOf(response: Response): number | null {
  const raw = response.headers.get("content-length");
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Total length from a Content-Range header ("bytes 5-49/50"); null when unparseable. */
function contentRangeTotalOf(response: Response): number | null {
  const raw = response.headers.get("content-range");
  if (raw === null) return null;
  const match = /^bytes \d+-\d+\/(\d+)$/.exec(raw.trim());
  return match?.[1] !== undefined ? Number(match[1]) : null;
}

/** Drop an untrusted .part pair (stray part, url/size mismatch, corruption). */
function discardPart(partPath: string): void {
  rmSync(partPath, { force: true });
  rmSync(controlPathFor(partPath), { force: true });
}

/** Best-effort control write: losing it only degrades the next run to a fresh start. */
function writeControl(partPath: string, control: PartControl): void {
  try {
    mkdirSync(dirname(partPath), { recursive: true });
    writeFileSync(controlPathFor(partPath), JSON.stringify(control));
  } catch {
    // never fatal
  }
}

/**
 * Stream a response body into path. receivedStart is the byte count already on
 * disk (append/resume), so onBytes always reports the file's running total;
 * total is the full payload length (null when unknown). The callback fires
 * after each chunk lands on disk. No hook → the original zero-overhead
 * pipeline, byte-for-byte behavior unchanged.
 */
async function streamBody(
  response: Response,
  path: string,
  append: boolean,
  receivedStart = 0,
  total: number | null = null,
  onBytes?: (received: number, total: number | null) => void,
): Promise<void> {
  if (!response.body) throw new Error("empty response body");
  mkdirSync(dirname(path), { recursive: true });
  if (!onBytes) {
    await pipeline(
      Readable.fromWeb(response.body as WebReadableStream),
      createWriteStream(path, { flags: append ? "a" : "w" }),
    );
    return;
  }
  // Progress-reporting variant: write() with callback resolves once the chunk
  // is flushed, so the reported byte count always trails real disk state.
  const out = createWriteStream(path, { flags: append ? "a" : "w" });
  const failed = new Promise<never>((_, reject) => out.once("error", reject));
  failed.catch(() => {}); // the error surfaces through the write/close awaits
  let received = receivedStart;
  try {
    for await (const chunk of Readable.fromWeb(response.body as WebReadableStream)) {
      const buf = chunk as Buffer;
      await Promise.race([
        new Promise<void>((resolve, reject) => {
          out.write(buf, (err?: Error | null) => (err ? reject(err) : resolve()));
        }),
        failed,
      ]);
      received += buf.length;
      onBytes(received, total);
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => (out.errored ? reject(out.errored) : resolve()));
    });
  } catch (err) {
    out.destroy();
    throw err;
  }
}

/**
 * Stream sourceUrl into partPath, resuming from prior .part state when the
 * control file vouches for it:
 * - part size === recorded size → payload complete, nothing to download
 * - partial pair → `Range: bytes=<part size>-`; 206 appends, 200 (range
 *   ignored) truncates and restarts, 416 means the part already covers the
 *   whole resource
 * - stray part without control, mismatched url, or incoherent sizes → the
 *   pair is untrusted: discarded, and the download restarts from zero
 *
 * Resolves once partPath holds the complete payload (the pair is left in
 * place for the caller to finalize). Throws on fetch/stream/HTTP failure —
 * the partial .part and its control file stay on disk for the next run.
 *
 * onBytes (optional) reports the file's running total after every chunk:
 * fresh 200 starts at 0, 206 resume starts at the existing part size, and a
 * 200 that ignores the Range restarts from 0 (the stale part is truncated).
 * total comes from Content-Length / Content-Range, null when absent. Both
 * already-complete branches (crash-landed pair, 416) report the full size
 * once so observers settle at 100%; no hook → no accounting at all.
 */
export async function downloadToPart(
  sourceUrl: string,
  partPath: string,
  fetchImpl: typeof fetch,
  onBytes?: (received: number, total: number | null) => void,
): Promise<void> {
  const control = readControl(controlPathFor(partPath));
  const partSize = existsSync(partPath) ? statSync(partPath).size : 0;
  const resumable =
    control !== null &&
    existsSync(partPath) &&
    control.url === sourceUrl &&
    (control.size === null || partSize <= control.size);
  if (resumable && control.size === partSize) {
    onBytes?.(partSize, control.size); // complete, crash-landed before finalize
    return;
  }
  if (!resumable && (control !== null || existsSync(partPath))) discardPart(partPath);

  const range = resumable && partSize > 0 ? `bytes=${partSize}-` : null;
  const response = await fetchImpl(sourceUrl, range ? { headers: { Range: range } } : undefined);

  if (range !== null) {
    if (response.status === 206) {
      const recordedSize = control?.size ?? null;
      const total = contentRangeTotalOf(response);
      if (recordedSize !== null && total !== null && total !== recordedSize) {
        // The resource changed under us — the partial bytes are worthless.
        discardPart(partPath);
        return downloadToPart(sourceUrl, partPath, fetchImpl, onBytes);
      }
      await streamBody(response, partPath, true, partSize, total, onBytes);
      return;
    }
    if (response.status === 416) {
      // Range starts past EOF: the part already covers the whole resource —
      // report the complete size once so observers settle at 100%.
      onBytes?.(partSize, control?.size ?? partSize);
      return;
    }
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    // 200 → server ignored the range: fall through and restart from zero.
  } else if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const total = contentLengthOf(response);
  writeControl(partPath, { url: sourceUrl, size: total });
  await streamBody(response, partPath, false, 0, total, onBytes);
}
