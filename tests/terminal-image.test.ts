import { encode as encodeJpeg } from "jpeg-js";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { coverToSixel } from "../src/terminal-image.js";

/** Encode a solid/per-row RGBA fixture as PNG bytes via pngjs. */
function pngBytes(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => [number, number, number, number],
): Uint8Array {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelAt(x, y);
      const i = (y * width + x) * 4;
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = a;
    }
  }
  return PNG.sync.write(png);
}

function respondingFetch(body: Uint8Array, headers?: Record<string, string>): typeof fetch {
  const init = headers === undefined ? {} : { headers };
  return () => Promise.resolve(new Response(body, init));
}

const RED: [number, number, number, number] = [255, 0, 0, 255];
const BLUE: [number, number, number, number] = [0, 0, 255, 255];

describe("coverToSixel", () => {
  it("encodes a known PNG fixture end to end (palette, bands, RLE, terminators)", async () => {
    // 8x8: rows 0-3 red, rows 4-7 blue. Two sixel bands; every row is a run of 8.
    const bytes = pngBytes(8, 8, (_x, y) => (y < 4 ? RED : BLUE));
    const sixel = await coverToSixel("https://cdn.example.com/cover.png", {
      fetchImpl: respondingFetch(bytes),
    });
    expect(sixel).toBe(
      "\x1bPq" +
        "#5;2;0;0;100#180;2;100;0;0" + // palette: cube blue 5, cube red 5*36
        "#5!8o#180!8N" + // band 1: blue rows 4-5 (bits 4-5 = 48+63='o'), red rows 0-3 (bits 0-3 = 15+63='N')
        "-" +
        "#5!8B" + // band 2: blue rows 6-7 (bits 0-1 = 3+63='B')
        "\x1b\\",
    );
  });

  it("decodes JPEG when the magic bytes say FF D8", async () => {
    const rgba = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 4 * 4; i++) {
      rgba[i * 4] = 255; // solid red, JPEG-encoded lossily
      rgba[i * 4 + 3] = 255;
    }
    const jpeg = encodeJpeg({ data: rgba, width: 4, height: 4 }, 100);
    const sixel = await coverToSixel("https://cdn.example.com/cover.jpg", {
      fetchImpl: respondingFetch(jpeg.data),
    });
    expect(sixel.startsWith("\x1bPq")).toBe(true);
    expect(sixel.endsWith("\x1b\\")).toBe(true);
    expect(sixel).toMatch(/#\d+;2;\d+;\d+;\d+/);
  });

  it("rejects bytes whose magic is neither JPEG nor PNG", async () => {
    const gif = new TextEncoder().encode("GIF89a-pretend-payload");
    await expect(
      coverToSixel("https://cdn.example.com/cover.gif", { fetchImpl: respondingFetch(gif) }),
    ).rejects.toThrow(/unsupported cover format/);
  });

  it("rejects covers over 20MB by declared Content-Length", async () => {
    const fetchImpl = respondingFetch(new Uint8Array(4), {
      "content-length": String(20 * 1024 * 1024 + 1),
    });
    await expect(
      coverToSixel("https://cdn.example.com/huge.png", { fetchImpl }),
    ).rejects.toThrow(/exceeds/);
  });

  it("rejects covers over 20MB by actual body size", async () => {
    const fetchImpl = respondingFetch(new Uint8Array(20 * 1024 * 1024 + 1));
    await expect(
      coverToSixel("https://cdn.example.com/huge.png", { fetchImpl }),
    ).rejects.toThrow(/exceeds/);
  });

  it("rejects when the fetch response is not ok", async () => {
    const fetchImpl: typeof fetch = () => Promise.resolve(new Response("nope", { status: 404 }));
    await expect(
      coverToSixel("https://cdn.example.com/missing.png", { fetchImpl }),
    ).rejects.toThrow(/HTTP 404/);
  });

  it("composites alpha onto black before quantizing", async () => {
    // 50% red over black = rgb(128,0,0) -> cube index 3*36 = 108 -> #108;2;60;0;0
    const bytes = pngBytes(4, 4, () => [255, 0, 0, 128]);
    const sixel = await coverToSixel("https://cdn.example.com/alpha.png", {
      fetchImpl: respondingFetch(bytes),
    });
    expect(sixel).toContain("#108;2;60;0;0");
  });

  it("scales down to maxWidthPx preserving aspect (nearest neighbor)", async () => {
    // 512x8 solid red -> default 256 wide, 4 tall: single band, one run of 256.
    const bytes = pngBytes(512, 8, () => RED);
    const sixel = await coverToSixel("https://cdn.example.com/wide.png", {
      fetchImpl: respondingFetch(bytes),
    });
    expect(sixel).toBe("\x1bPq#180;2;100;0;0#180!256N\x1b\\");
  });

  it("honors an explicit maxWidthPx", async () => {
    // 8x4 scaled to 4 wide -> 4x2: single band, one run of 4, 2 rows (bits 0-1 = 'B').
    const bytes = pngBytes(8, 4, () => RED);
    const sixel = await coverToSixel("https://cdn.example.com/cover.png", {
      maxWidthPx: 4,
      fetchImpl: respondingFetch(bytes),
    });
    expect(sixel).toBe("\x1bPq#180;2;100;0;0#180!4B\x1b\\");
  });
});
