import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDump } from "../src/cli/commands/dump.js";
import { runServe } from "../src/cli/commands/serve.js";
import { createUI, type UI } from "../src/cli/presentation/index.js";
import { dumpLibrary } from "../src/dump/dump.js";
import { openStore } from "../src/store/db.js";
import type { AlbumDetail, Snapshot, SongDetail, Store } from "../src/types.js";

/** In-memory Writable so tests assert on semantic text, never ANSI bytes. */
class MemoryStream extends Writable {
  private chunks: string[] = [];
  override _write(chunk: unknown, _encoding: string, callback: () => void): void {
    this.chunks.push(String(chunk));
    callback();
  }
  get text(): string {
    return this.chunks.join("");
  }
}

const makeUI = (): { ui: UI; out: MemoryStream; err: MemoryStream } => {
  const out = new MemoryStream();
  const err = new MemoryStream();
  const ui = createUI({
    out,
    err,
    caps: { interactive: false, prompts: false, color: false, unicode: false },
  });
  return { ui, out, err };
};

const songA: SongDetail = {
  cid: "200",
  name: "Alpha Song",
  albumCid: "A1",
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/s200.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
};
const songB: SongDetail = {
  cid: "201",
  name: "毛茸茸大决战！",
  albumCid: "A2",
  artists: ["MSR", "塞壬唱片"],
  sourceUrl: null,
  lyricUrl: "https://cdn.example.com/s201.lrc",
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
};
const albumA: AlbumDetail = {
  cid: "A1",
  name: "Alpha Album",
  artists: ["MSR"],
  coverUrl: "https://cdn.example.com/a1.png",
  coverDeUrl: "https://cdn.example.com/a1_de.png",
  intro: "intro",
  belong: "Arknights",
  songs: [{ cid: "200", name: "Alpha Song", artists: ["MSR"] }],
};
const albumB: AlbumDetail = {
  cid: "A2",
  name: "Beta & <Album>",
  artists: ["MSR"],
  coverUrl: "https://cdn.example.com/a2.png",
  coverDeUrl: "https://cdn.example.com/a2_de.png",
  intro: "intro",
  belong: "Arknights",
  songs: [{ cid: "201", name: "毛茸茸大决战！", artists: ["MSR", "塞壬唱片"] }],
};
const snapshot: Snapshot = { songs: [songA, songB], albums: [albumA, albumB] };

let savedExitCode: number | string | null | undefined;

beforeEach(() => {
  savedExitCode = process.exitCode;
  process.exitCode = undefined;
});

afterEach(() => {
  process.exitCode = savedExitCode;
});

describe("runDump", () => {
  let dir: string;
  let store: Store;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-cli-dump-"));
    store = openStore(join(dir, "siren.db"));
    store.replaceAll(snapshot);
  });

  afterEach(() => {
    // runDump does not own the store — the assembly layer closes it.
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes byte-pure JSON to stdout, nothing to stderr", async () => {
    const { ui, out, err } = makeUI();
    await runDump({ format: "json" }, store, ui);
    expect(out.text).toBe(`${dumpLibrary(store, { format: "json" })}\n`);
    expect(JSON.parse(out.text)).toHaveLength(2);
    expect(err.text).toBe("");
    expect(out.text).not.toMatch(/\[/);
    expect(process.exitCode).toBeUndefined();
  });

  it("writes CSV to stdout byte-identical to the render (single trailing newline)", async () => {
    const { ui, out, err } = makeUI();
    await runDump({ format: "csv" }, store, ui);
    expect(out.text).toBe(dumpLibrary(store, { format: "csv" }));
    expect(out.text.endsWith("\n")).toBe(true);
    expect(out.text.endsWith("\n\n")).toBe(false);
    expect(err.text).toBe("");
  });

  it("writes XML to stdout byte-identical to the render", async () => {
    const { ui, out, err } = makeUI();
    await runDump({ format: "xml" }, store, ui);
    expect(out.text).toBe(dumpLibrary(store, { format: "xml" }));
    expect(out.text).toContain("&amp; &lt;Album&gt;");
    expect(err.text).toBe("");
  });

  it("restricts the dump to one album when --album is given", async () => {
    const { ui, out } = makeUI();
    await runDump({ format: "json", album: "A1" }, store, ui);
    expect(out.text).toBe(`${dumpLibrary(store, { format: "json", albumCid: "A1" })}\n`);
    expect(JSON.parse(out.text)).toHaveLength(1);
  });

  it("writes --out to a file and reports success on stderr only", async () => {
    const { ui, out, err } = makeUI();
    const target = join(dir, "library.csv");
    await runDump({ format: "csv", out: target }, store, ui);
    expect(readFileSync(target, "utf8")).toBe(dumpLibrary(store, { format: "csv" }));
    expect(out.text).toBe("");
    expect(err.text).toContain(`Wrote ${target}`);
    expect(process.exitCode).toBeUndefined();
  });

  it("rejects an unknown format with an error and exit code 1", async () => {
    const { ui, out, err } = makeUI();
    await runDump({ format: "yaml" }, store, ui);
    expect(out.text).toBe("");
    expect(err.text).toContain('unknown format "yaml"');
    expect(err.text).toContain("json | csv | xml");
    expect(process.exitCode).toBe(1);
  });
});

describe("runServe validation", () => {
  let dir: string;
  let store: Store;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-cli-serve-"));
    store = openStore(join(dir, "siren.db"));
    store.replaceAll(snapshot);
  });

  afterEach(() => {
    // Both validation-failure paths close the store themselves (serve owns it).
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects a non-numeric --port with an error and exit code 1", () => {
    const { ui, out, err } = makeUI();
    runServe({ port: "abc", host: "127.0.0.1", dir: join(dir, "lib") }, store, ui);
    expect(out.text).toBe("");
    expect(err.text).toContain('invalid --port "abc"');
    expect(process.exitCode).toBe(1);
    // Store was closed by the failure path — further use throws.
    expect(() => store.library()).toThrow();
  });

  it("rejects a bogus explicit --ffmpeg path with an error and exit code 1", () => {
    const { ui, out, err } = makeUI();
    const bogus = join(dir, "no-such-ffmpeg");
    runServe(
      { port: "7878", host: "127.0.0.1", dir: join(dir, "lib"), ffmpeg: bogus },
      store,
      ui,
    );
    expect(out.text).toBe("");
    expect(err.text).toContain(`--ffmpeg: no such file: ${bogus}`);
    expect(process.exitCode).toBe(1);
    expect(() => store.library()).toThrow();
  });
});
