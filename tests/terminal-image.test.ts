import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  detectRenderer,
  renderCoverImage,
  type ImageRenderer,
} from "../src/terminal-image.js";

/** Solid-color PNG fixture. */
function pngFixture(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

/** Incompressible PNG fixture whose base64 payload spans many kitty chunks. */
function noisyPngFixture(width: number, height: number): Promise<Buffer> {
  return sharp(randomBytes(width * height * 4), {
    raw: { width, height, channels: 4 },
  })
    .png()
    .toBuffer();
}

function respondingFetch(body: Buffer, headers?: Record<string, string>): typeof fetch {
  const init = headers === undefined ? {} : { headers };
  return () => Promise.resolve(new Response(new Uint8Array(body), init));
}

/** Split a kitty stream into its APC chunks, dropping the trailing empty tail. */
function kittyChunks(stream: string): string[] {
  expect(stream.endsWith("\x1b\\")).toBe(true);
  return stream.slice(0, -2).split("\x1b\\");
}

describe("detectRenderer", () => {
  const cases: Array<[string, NodeJS.ProcessEnv, ImageRenderer["kind"] | null]> = [
    ["TERM names kitty", { TERM: "xterm-kitty" }, "kitty"],
    ["KITTY_WINDOW_ID is set", { KITTY_WINDOW_ID: "1", TERM: "xterm-256color" }, "kitty"],
    ["TERM_PROGRAM is WezTerm", { TERM_PROGRAM: "WezTerm" }, "kitty"],
    ["TERM_PROGRAM is ghostty", { TERM_PROGRAM: "ghostty" }, "kitty"],
    ["TERM_PROGRAM is kitty", { TERM_PROGRAM: "kitty" }, "kitty"],
    ["TERM_PROGRAM is iTerm.app", { TERM_PROGRAM: "iTerm.app" }, "iterm2"],
    ["WT_SESSION is set", { WT_SESSION: "abc123", TERM: "xterm-256color" }, "sixel"],
    ["TERM names sixel", { TERM: "xterm-sixel" }, "sixel"],
    ["TERM is foot", { TERM: "foot" }, "sixel"],
    ["TERM is mlterm", { TERM: "mlterm" }, "sixel"],
    ["TERM_PROGRAM is mintty", { TERM_PROGRAM: "mintty" }, "sixel"],
    ["nothing matches", { TERM: "xterm-256color", TERM_PROGRAM: "vscode" }, null],
    ["empty environment", {}, null],
    [
      "kitty beats sixel (WezTerm with WT_SESSION)",
      { TERM_PROGRAM: "WezTerm", WT_SESSION: "abc123" },
      "kitty",
    ],
    [
      "kitty beats iterm2 (KITTY_WINDOW_ID under iTerm)",
      { KITTY_WINDOW_ID: "1", TERM_PROGRAM: "iTerm.app" },
      "kitty",
    ],
    [
      "iterm2 beats sixel (iTerm with WT_SESSION)",
      { TERM_PROGRAM: "iTerm.app", WT_SESSION: "abc123" },
      "iterm2",
    ],
  ];
  for (const [label, env, kind] of cases) {
    it(label, () => {
      const renderer = detectRenderer(env);
      if (kind === null) {
        expect(renderer).toBeNull();
      } else {
        expect(renderer?.kind).toBe(kind);
        expect(renderer?.supported()).toBe(true);
      }
    });
  }
});

describe("kitty renderer", () => {
  const env: NodeJS.ProcessEnv = { TERM_PROGRAM: "WezTerm" };

  it("emits a single-chunk APC sequence for a small PNG", async () => {
    const renderer = detectRenderer(env);
    expect(renderer?.kind).toBe("kitty");
    const out = await renderer!.render(await pngFixture(4, 4));
    const chunks = kittyChunks(out);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatch(/^\x1b_Ga=T,f=100,m=0;/);
    const payload = chunks[0]!.slice(chunks[0]!.indexOf(";") + 1);
    expect(Buffer.from(payload, "base64").subarray(0, 4)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
  });

  it("chunks large payloads at 4096 bytes with m=1/m=0 continuation flags", async () => {
    const renderer = detectRenderer(env)!;
    const out = await renderer.render(await noisyPngFixture(128, 128), { maxWidthPx: 128 });
    const chunks = kittyChunks(out);
    expect(chunks.length).toBeGreaterThan(2);
    for (const [index, chunk] of chunks.entries()) {
      const header = chunk.slice(0, chunk.indexOf(";") + 1);
      const payload = chunk.slice(chunk.indexOf(";") + 1);
      expect(payload.length).toBeLessThanOrEqual(4096);
      if (index === 0) {
        expect(header).toBe("\x1b_Ga=T,f=100,m=1;");
      } else if (index === chunks.length - 1) {
        expect(header).toBe("\x1b_Gm=0;");
      } else {
        expect(header).toBe("\x1b_Gm=1;");
      }
    }
  });

  it("clear() deletes all images, clear(id) deletes one image and frees its data", () => {
    const renderer = detectRenderer(env)!;
    expect(renderer.clear()).toBe("\x1b_Ga=d,d=A;\x1b\\");
    expect(renderer.clear("7")).toBe("\x1b_Ga=d,d=I,i=7;\x1b\\");
  });
});

describe("iterm2 renderer", () => {
  const env: NodeJS.ProcessEnv = { TERM_PROGRAM: "iTerm.app" };

  it("emits an OSC 1337 inline file sequence with a base64 PNG and BEL", async () => {
    const renderer = detectRenderer(env)!;
    const out = await renderer.render(await pngFixture(8, 8), { maxWidthPx: 256 });
    expect(out.startsWith("\x1b]1337;File=inline=1;preserveAspectRatio=1;width=")).toBe(true);
    expect(out.endsWith("\x07")).toBe(true);
    // 8px-wide source under a 256 ceiling is not enlarged.
    expect(out).toContain("width=8px");
    const payload = out.slice(out.indexOf(":") + 1, -1);
    expect(Buffer.from(payload, "base64").subarray(0, 4)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
  });

  it("downscales to maxWidthPx and reports the resized width", async () => {
    const renderer = detectRenderer(env)!;
    const out = await renderer.render(await pngFixture(200, 100), { maxWidthPx: 100 });
    expect(out).toContain("width=100px");
  });

  it("clear() is a no-op for iterm2", () => {
    const renderer = detectRenderer(env)!;
    expect(renderer.clear()).toBe("");
    expect(renderer.clear("3")).toBe("");
  });
});

describe("sixel renderer", () => {
  const env: NodeJS.ProcessEnv = { WT_SESSION: "abc123" };

  it("encodes a real 4x4 PNG end to end: introducer through FINALIZER", async () => {
    const renderer = detectRenderer(env)!;
    const out = await renderer.render(await pngFixture(4, 4));
    expect(out.startsWith("\x1bP")).toBe(true);
    expect(out.endsWith("\x1b\\")).toBe(true);
    // Palette definition and at least one sixel data character between the guards.
    expect(out.length).toBeGreaterThan("\x1bP0;0;q\x1b\\".length);
    expect(out).toMatch(/#\d+;2;\d+;\d+;\d+/);
  });

  it("clear() is a no-op for sixel", () => {
    const renderer = detectRenderer(env)!;
    expect(renderer.clear()).toBe("");
  });
});

describe("renderCoverImage", () => {
  it("returns null when the terminal supports no image protocol", async () => {
    const out = await renderCoverImage("https://cdn.example.com/cover.png", {
      fetchImpl: respondingFetch(await pngFixture(4, 4)),
      env: {},
    });
    expect(out).toBeNull();
  });

  it("throws when the fetch fails", async () => {
    const fetchImpl: typeof fetch = () =>
      Promise.resolve(new Response("nope", { status: 404 }));
    await expect(
      renderCoverImage("https://cdn.example.com/missing.png", {
        fetchImpl,
        env: { TERM_PROGRAM: "iTerm.app" },
      }),
    ).rejects.toThrow(/HTTP 404/);
  });

  it("rejects covers over 20MB by Content-Length", async () => {
    const fetchImpl = respondingFetch(Buffer.alloc(8), {
      "content-length": String(21 * 1024 * 1024),
    });
    await expect(
      renderCoverImage("https://cdn.example.com/huge.png", {
        fetchImpl,
        env: { TERM_PROGRAM: "iTerm.app" },
      }),
    ).rejects.toThrow(/exceeds/);
  });

  it("rejects covers over 20MB by actual body size", async () => {
    const fetchImpl = respondingFetch(Buffer.alloc(21 * 1024 * 1024));
    await expect(
      renderCoverImage("https://cdn.example.com/huge.png", {
        fetchImpl,
        env: { TERM_PROGRAM: "iTerm.app" },
      }),
    ).rejects.toThrow(/exceeds/);
  });

  it("renders with the detected renderer when the terminal matches", async () => {
    const out = await renderCoverImage("https://cdn.example.com/cover.png", {
      fetchImpl: respondingFetch(await pngFixture(4, 4)),
      env: { TERM_PROGRAM: "iTerm.app" },
    });
    expect(out).not.toBeNull();
    expect(out!.startsWith("\x1b]1337;File=inline=1;")).toBe(true);
  });

  it("routes sixel-detected terminals through the sixel encoder", async () => {
    const out = await renderCoverImage("https://cdn.example.com/cover.png", {
      fetchImpl: respondingFetch(await pngFixture(4, 4)),
      env: { WT_SESSION: "abc123" },
    });
    expect(out!.startsWith("\x1bP")).toBe(true);
    expect(out!.endsWith("\x1b\\")).toBe(true);
  });
});
