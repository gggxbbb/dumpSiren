import { decode as decodeJpeg } from "jpeg-js";
import { PNG } from "pngjs";

/** Hard cap on fetched cover bytes; anything larger is rejected outright. */
const MAX_COVER_BYTES = 20 * 1024 * 1024;

/** Default ceiling on cover width; wider images are scaled down to fit. */
const DEFAULT_MAX_WIDTH_PX = 256;

/** Cube levels of the 216-color (6x6x6) palette section. */
const CUBE_STEP = 51;

/** Number of grayscale steps in the palette (indices 216..255). */
const GRAY_STEPS = 40;

/** RGB spread at or below which a pixel is quantized onto the gray ramp. */
const GRAY_TOLERANCE = 4;

interface RgbImage {
  width: number;
  height: number;
  /** RGB, 3 bytes per pixel, row-major, alpha already composited away. */
  data: Uint8Array;
}

/** Fetch cover bytes, refusing anything over MAX_COVER_BYTES (header or body). */
async function fetchCover(coverUrl: string, fetchImpl: typeof fetch): Promise<Uint8Array> {
  const response = await fetchImpl(coverUrl);
  if (!response.ok) {
    throw new Error(`cover fetch failed: HTTP ${response.status}`);
  }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_COVER_BYTES) {
    throw new Error(`cover exceeds ${MAX_COVER_BYTES} bytes (Content-Length ${declared})`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_COVER_BYTES) {
    throw new Error(`cover exceeds ${MAX_COVER_BYTES} bytes (body ${bytes.byteLength})`);
  }
  return bytes;
}

/** Decode JPEG/PNG by magic bytes into RGBA; anything else is rejected. */
function decodeCover(bytes: Uint8Array): { width: number; height: number; data: Uint8Array } {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const jpeg = decodeJpeg(bytes, { formatAsRGBA: true });
    return { width: jpeg.width, height: jpeg.height, data: jpeg.data };
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const png = PNG.sync.read(Buffer.from(bytes));
    return { width: png.width, height: png.height, data: png.data };
  }
  throw new Error("unsupported cover format (expected JPEG or PNG)");
}

/** Composite RGBA onto a black background, dropping the alpha channel. */
function compositeOnBlack(
  width: number,
  height: number,
  rgba: Uint8Array,
): RgbImage {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    const alpha = rgba[i * 4 + 3] ?? 0;
    for (let c = 0; c < 3; c++) {
      const channel = rgba[i * 4 + c] ?? 0;
      rgb[i * 3 + c] = Math.round((channel * alpha) / 255);
    }
  }
  return { width, height, data: rgb };
}

/** Nearest-neighbor downscale so width fits maxWidthPx, preserving aspect. */
function scaleDown(image: RgbImage, maxWidthPx: number): RgbImage {
  if (image.width <= maxWidthPx) {
    return image;
  }
  const width = maxWidthPx;
  const height = Math.max(1, Math.round((image.height * width) / image.width));
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const srcY = Math.floor((y * image.height) / height);
    for (let x = 0; x < width; x++) {
      const srcX = Math.floor((x * image.width) / width);
      const src = (srcY * image.width + srcX) * 3;
      const dst = (y * width + x) * 3;
      data[dst] = image.data[src] ?? 0;
      data[dst + 1] = image.data[src + 1] ?? 0;
      data[dst + 2] = image.data[src + 2] ?? 0;
    }
  }
  return { width, height, data };
}

/**
 * Quantize one RGB pixel to a palette index: 0..215 are the 6x6x6 color
 * cube, 216..255 are the 40-step gray ramp. Near-gray pixels go to the ramp.
 */
function quantize(r: number, g: number, b: number): number {
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  if (spread <= GRAY_TOLERANCE) {
    const gray = Math.round((r + g + b) / 3);
    return 216 + Math.round((gray * (GRAY_STEPS - 1)) / 255);
  }
  return (
    Math.round(r / CUBE_STEP) * 36 + Math.round(g / CUBE_STEP) * 6 + Math.round(b / CUBE_STEP)
  );
}

/** RGB components (0-255) of a palette index, inverse of quantize(). */
function paletteColor(index: number): [number, number, number] {
  if (index >= 216) {
    const gray = Math.round(((index - 216) * 255) / (GRAY_STEPS - 1));
    return [gray, gray, gray];
  }
  const r = Math.floor(index / 36) * CUBE_STEP;
  const g = (Math.floor(index / 6) % 6) * CUBE_STEP;
  const b = (index % 6) * CUBE_STEP;
  return [r, g, b];
}

/** RLE-compress a row of sixel char codes: runs of 4+ become !<count><char>. */
function rleRow(chars: number[]): string {
  let out = "";
  let i = 0;
  while (i < chars.length) {
    let j = i;
    while (j < chars.length && chars[j] === chars[i]) {
      j++;
    }
    const run = j - i;
    const ch = String.fromCharCode(chars[i] ?? 63);
    out += run >= 4 ? `!${run}${ch}` : ch.repeat(run);
    i = j;
  }
  return out;
}

/** Encode quantized palette indices as a sixel stream (6-pixel-high bands). */
function encodeSixel(indices: Uint8Array, width: number, height: number): string {
  const used = new Uint8Array(256);
  for (const index of indices) {
    used[index] = 1;
  }

  let out = "\x1bPq";
  const to100 = (c: number) => Math.round((c * 100) / 255);
  for (let n = 0; n < 256; n++) {
    if (used[n] === 1) {
      const [r, g, b] = paletteColor(n);
      out += `#${n};2;${to100(r)};${to100(g)};${to100(b)}`;
    }
  }

  for (let bandTop = 0; bandTop < height; bandTop += 6) {
    if (bandTop > 0) {
      out += "-";
    }
    const bandHeight = Math.min(6, height - bandTop);
    for (let n = 0; n < 256; n++) {
      if (used[n] !== 1) {
        continue;
      }
      let inBand = false;
      for (let k = 0; k < bandHeight && !inBand; k++) {
        for (let x = 0; x < width; x++) {
          if (indices[(bandTop + k) * width + x] === n) {
            inBand = true;
            break;
          }
        }
      }
      if (!inBand) {
        continue;
      }
      out += `#${n}`;
      const chars: number[] = [];
      for (let x = 0; x < width; x++) {
        let bits = 0;
        for (let k = 0; k < bandHeight; k++) {
          if (indices[(bandTop + k) * width + x] === n) {
            bits |= 1 << k;
          }
        }
        chars.push(63 + bits);
      }
      out += rleRow(chars);
    }
  }

  return `${out}\x1b\\`;
}

export interface CoverToSixelOptions {
  /** Width ceiling in pixels; wider covers scale down proportionally. */
  maxWidthPx?: number;
  /** Fetch implementation; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Fetch a cover image and render it as a sixel sequence the caller can write
 * straight to stdout. JPEG/PNG only; fetch, size, and decode failures throw —
 * the caller catches and skips the image. No terminal capability probing.
 */
export async function coverToSixel(
  coverUrl: string,
  opts?: CoverToSixelOptions,
): Promise<string> {
  const maxWidthPx = Math.max(1, Math.floor(opts?.maxWidthPx ?? DEFAULT_MAX_WIDTH_PX));
  const fetchImpl = opts?.fetchImpl ?? fetch;

  const bytes = await fetchCover(coverUrl, fetchImpl);
  const decoded = decodeCover(bytes);
  const rgb = scaleDown(
    compositeOnBlack(decoded.width, decoded.height, decoded.data),
    maxWidthPx,
  );

  const indices = new Uint8Array(rgb.width * rgb.height);
  for (let i = 0; i < indices.length; i++) {
    indices[i] = quantize(rgb.data[i * 3] ?? 0, rgb.data[i * 3 + 1] ?? 0, rgb.data[i * 3 + 2] ?? 0);
  }
  return encodeSixel(indices, rgb.width, rgb.height);
}
