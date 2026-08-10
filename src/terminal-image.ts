import sharp from "sharp";
import { image2sixel } from "sixel";

/** Hard cap on fetched cover bytes; anything larger is rejected outright. */
const MAX_COVER_BYTES = 20 * 1024 * 1024;

/** Default ceiling on cover width; wider images are scaled down to fit. */
const DEFAULT_MAX_WIDTH_PX = 256;

/** Kitty graphics protocol payload limit per APC chunk, in base64 bytes. */
const KITTY_CHUNK_BYTES = 4096;

/**
 * A terminal image protocol adapter. `render` returns the escape sequence the
 * caller writes to stdout; `clear` returns the sequence that removes a
 * previously rendered image ("" when the protocol cannot delete).
 */
export interface ImageRenderer {
  readonly kind: "kitty" | "iterm2" | "sixel";
  supported(): boolean;
  render(image: Buffer, opts?: { maxWidthPx?: number }): Promise<string>;
  clear(id?: string): string;
}

/**
 * Kitty Graphics Protocol: PNG bytes as chunked base64 inside APC sequences.
 * The first chunk carries `a=T,f=100` (transmit-and-display, PNG), each chunk
 * is at most 4096 payload bytes, `m=1` continues and `m=0` ends the stream.
 */
class KittyRenderer implements ImageRenderer {
  readonly kind = "kitty";

  supported(): boolean {
    return true;
  }

  async render(image: Buffer, opts?: { maxWidthPx?: number }): Promise<string> {
    const png = await sharp(image)
      .resize({ width: opts?.maxWidthPx ?? DEFAULT_MAX_WIDTH_PX, withoutEnlargement: true })
      .png()
      .toBuffer();
    const payload = png.toString("base64");
    const chunks: string[] = [];
    for (let offset = 0; offset < payload.length; offset += KITTY_CHUNK_BYTES) {
      const last = offset + KITTY_CHUNK_BYTES >= payload.length;
      const keys = offset === 0 ? `a=T,f=100,m=${last ? 0 : 1}` : `m=${last ? 0 : 1}`;
      chunks.push(`\x1b_G${keys};${payload.slice(offset, offset + KITTY_CHUNK_BYTES)}\x1b\\`);
    }
    return chunks.join("");
  }

  clear(id?: string): string {
    // a=d deletes; uppercase d values also free the image data. d=I scopes to
    // the image id in the i key, d=A wipes every image.
    return id === undefined ? "\x1b_Ga=d,d=A;\x1b\\" : `\x1b_Ga=d,d=I,i=${id};\x1b\\`;
  }
}

/** iTerm2 inline image: OSC 1337 with a base64 PNG payload, BEL-terminated. */
class Iterm2Renderer implements ImageRenderer {
  readonly kind = "iterm2";

  supported(): boolean {
    return true;
  }

  async render(image: Buffer, opts?: { maxWidthPx?: number }): Promise<string> {
    const { data, info } = await sharp(image)
      .resize({ width: opts?.maxWidthPx ?? DEFAULT_MAX_WIDTH_PX, withoutEnlargement: true })
      .png()
      .toBuffer({ resolveWithObject: true });
    return `\x1b]1337;File=inline=1;preserveAspectRatio=1;width=${info.width}px:${data.toString("base64")}\x07`;
  }

  clear(): string {
    return "";
  }
}

/**
 * Sixel fallback: raw RGBA pixels encoded by the `sixel` package, which wraps
 * the data in its own introducer/finalizer. Only ever constructed when the
 * environment claims sixel support.
 */
class SixelRenderer implements ImageRenderer {
  readonly kind = "sixel";

  supported(): boolean {
    return true;
  }

  async render(image: Buffer, opts?: { maxWidthPx?: number }): Promise<string> {
    const { data, info } = await sharp(image)
      .resize({ width: opts?.maxWidthPx ?? DEFAULT_MAX_WIDTH_PX, withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return image2sixel(data, info.width, info.height);
  }

  clear(): string {
    return "";
  }
}

/**
 * Pick the best renderer for the terminal described by `env`, priority
 * kitty > iterm2 > sixel. Returns null when no protocol is advertised; the
 * caller then skips the image entirely.
 */
export function detectRenderer(env: NodeJS.ProcessEnv = process.env): ImageRenderer | null {
  const term = env.TERM ?? "";
  const termProgram = env.TERM_PROGRAM ?? "";
  if (
    term.includes("kitty") ||
    env.KITTY_WINDOW_ID !== undefined ||
    termProgram === "WezTerm" ||
    termProgram === "ghostty" ||
    termProgram === "kitty"
  ) {
    return new KittyRenderer();
  }
  if (termProgram === "iTerm.app") {
    return new Iterm2Renderer();
  }
  if (
    env.WT_SESSION !== undefined ||
    term.includes("sixel") ||
    term === "foot" ||
    term === "mlterm" ||
    termProgram === "mintty"
  ) {
    return new SixelRenderer();
  }
  return null;
}

/** Fetch cover bytes, refusing anything over MAX_COVER_BYTES (header or body). */
async function fetchCover(coverUrl: string, fetchImpl: typeof fetch): Promise<Buffer> {
  const response = await fetchImpl(coverUrl);
  if (!response.ok) {
    throw new Error(`cover fetch failed: HTTP ${response.status}`);
  }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_COVER_BYTES) {
    throw new Error(`cover exceeds ${MAX_COVER_BYTES} bytes (Content-Length ${declared})`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > MAX_COVER_BYTES) {
    throw new Error(`cover exceeds ${MAX_COVER_BYTES} bytes (body ${bytes.byteLength})`);
  }
  return bytes;
}

export interface RenderCoverImageOptions {
  /** Cover width ceiling in pixels; defaults to 256. */
  maxWidthPx?: number;
  /** Fetch override for tests. */
  fetchImpl?: typeof fetch;
  /** Environment override for renderer detection; defaults to process.env. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Fetch a cover image and render it for the current terminal. Returns null
 * when the terminal supports no known image protocol (the caller skips the
 * image); fetch and decode failures throw, and the caller catches and skips.
 */
export async function renderCoverImage(
  coverUrl: string,
  opts?: RenderCoverImageOptions,
): Promise<string | null> {
  const bytes = await fetchCover(coverUrl, opts?.fetchImpl ?? fetch);
  const renderer = detectRenderer(opts?.env);
  if (renderer === null) return null;
  return renderer.render(bytes, { maxWidthPx: opts?.maxWidthPx ?? DEFAULT_MAX_WIDTH_PX });
}
