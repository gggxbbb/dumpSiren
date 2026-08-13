import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runDownload, type DownloadArgs } from "../src/cli/commands/download.js";
import { createUI, type TerminalCaps, type UI } from "../src/cli/presentation/index.js";
import { openStore } from "../src/store/db.js";
import type { Snapshot, SongDetail, Store } from "../src/types.js";
import { MemoryStream } from "./presentation/helpers.js";

const song1: SongDetail = {
  cid: "101",
  name: "Lone Trail",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/audio/s101.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  // matches the 6-byte "AUDIO1" body so the run's overall progress reaches 1
  sizeBytes: 6,
};

const song2: SongDetail = {
  cid: "102",
  name: "Sparkling Justice",
  albumCid: null,
  artists: ["塞壬唱片-MSR"],
  sourceUrl: "https://cdn.example.com/audio/s102.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: 6,
};

const fixture: Snapshot = { songs: [song1, song2], albums: [] };

/** Scripted fetch at the system boundary: url → Response factory; tracks calls. */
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

/** 200 response without a Content-Length header — total unknown. */
function unknownLengthOk(body: string): () => Response {
  return () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  };
}

const ok = (body: string) => () => new Response(body, { status: 200 });

const nonInteractive: TerminalCaps = {
  interactive: false,
  prompts: false,
  color: false,
  unicode: true,
};

const interactive: TerminalCaps = {
  interactive: true,
  prompts: true,
  color: false,
  unicode: true,
};

const bothSongs: DownloadArgs = {
  targets: ["101", "102"],
  yes: true,
  dir: "",
  force: false,
  all: false,
  lyric: true,
};

describe("runDownload", () => {
  let dir: string;
  let libDir: string;
  let store: Store;
  let out: MemoryStream;
  let err: MemoryStream;
  let savedPath: string | undefined;
  let savedExitCode: string | number | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-cli-download-"));
    libDir = join(dir, "library");
    store = openStore(join(dir, "siren.db"));
    store.replaceAll(fixture);
    out = new MemoryStream();
    err = new MemoryStream();
    // Force the wav fallback regardless of the host machine: with an empty
    // PATH, resolveFfmpeg's PATH lookup finds nothing (ADR-0004).
    savedPath = process.env.PATH;
    process.env.PATH = "";
    savedExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    process.exitCode = savedExitCode as number | undefined;
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("previews the plan on err in section → count → table order, out stays pure", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": ok("AUDIO1"),
      "https://cdn.example.com/audio/s102.wav": ok("AUDIO2"),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, dir: libDir }, store, ui);

    expect(out.text).toBe(""); // download never writes to stdout
    const text = err.stripped;
    const sectionAt = text.indexOf("Download");
    const countAt = text.indexOf("2 songs selected");
    const tableAt = text.indexOf("CID");
    expect(sectionAt).toBeGreaterThanOrEqual(0);
    expect(countAt).toBeGreaterThan(sectionAt);
    expect(tableAt).toBeGreaterThan(countAt);
    expect(text).toContain("TITLE");
    expect(text).toContain("ARTIST");
    expect(text).toContain("SIZE");
    expect(text.indexOf("101")).toBeLessThan(text.indexOf("102"));
    expect(text).toContain("Lone Trail");
    expect(text).toContain("Sparkling Justice");
    expect(text).toContain("塞壬唱片-MSR");
    // apt-style estimate: both songs download (nothing on disk yet), 12 B total
    expect(text).toContain("Need to download 12 B (2 songs)");
    expect(text).not.toContain("Already on disk");
  });

  it("success: per-song done lines on err, files on disk, summary with count/size/time, exit 0", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": ok("AUDIO1"),
      "https://cdn.example.com/audio/s102.wav": ok("AUDIO2"),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, dir: libDir }, store, ui);

    expect(readFileSync(join(libDir, "_singles", "Lone Trail.wav"), "utf8")).toBe("AUDIO1");
    expect(readFileSync(join(libDir, "_singles", "Sparkling Justice.wav"), "utf8")).toBe("AUDIO2");
    const text = err.stripped;
    expect(text).toContain(join(libDir, "_singles", "Lone Trail.wav"));
    expect(text).toContain(join(libDir, "_singles", "Sparkling Justice.wav"));
    expect(text).toMatch(/Download complete · 2 songs · 12 B · \d+\.\d+s/);
    expect(text).not.toContain("Failed");
    expect(process.exitCode).toBeUndefined();
  });

  it.each(["no", "cancel"] as const)(
    "confirm %s: prints the plan, cancels without downloading, exit 0",
    async (answer) => {
      const { fetchImpl, calls } = scriptedFetch({});
      vi.stubGlobal("fetch", fetchImpl);
      const ui: UI = {
        ...createUI({ out, err, caps: interactive }),
        confirm: async () => answer,
      };

      await runDownload({ ...bothSongs, dir: libDir, yes: false }, store, ui);

      expect(err.stripped).toContain("2 songs selected"); // plan preview still shown
      expect(err.stripped).toContain("Download cancelled");
      expect(calls).toEqual([]); // nothing fetched
      expect(process.exitCode).toBeUndefined();
    },
  );

  it("non-interactive terminal without --yes: clear error, exit 1, no download", async () => {
    const { fetchImpl, calls } = scriptedFetch({});
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, dir: libDir, yes: false }, store, ui);

    expect(err.stripped).toContain("non-interactive terminal — pass --yes to confirm the plan");
    expect(calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("partial failure: failed song gets a fail line, summary plus Failed count, exit 1", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": ok("AUDIO1"),
      // s102.wav unhandled → 404 → failed
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, dir: libDir }, store, ui);

    const text = err.stripped;
    expect(text).toMatch(/102: .*404/); // per-song fail detail
    expect(text).toMatch(/Download complete · 1 songs · 6 B · \d+\.\d+s/);
    expect(text).toContain("Failed 1 song(s)");
    expect(process.exitCode).toBe(1);
    expect(readFileSync(join(libDir, "_singles", "Lone Trail.wav"), "utf8")).toBe("AUDIO1");
  });

  it("zero hits: per-target resolve errors plus 'nothing to download', exit 1", async () => {
    const { fetchImpl, calls } = scriptedFetch({});
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, targets: ["ghost"], dir: libDir }, store, ui);

    expect(err.stripped).toContain("Unable to locate target 'ghost'");
    expect(err.stripped).toContain("nothing to download");
    expect(calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("resolve errors are non-fatal when other targets hit: error line, then the download proceeds", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": ok("AUDIO1"),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, targets: ["ghost", "101"], dir: libDir }, store, ui);

    const text = err.stripped;
    expect(text).toContain("Unable to locate target 'ghost'");
    expect(text).toContain("1 songs selected");
    expect(text).toMatch(/Download complete · 1 songs/);
    expect(process.exitCode).toBeUndefined();
  });

  it("skipped songs are counted in a muted summary line", async () => {
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(join(libDir, "_singles", "Lone Trail.wav"), "OLD");
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s102.wav": ok("AUDIO2"),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, dir: libDir }, store, ui);

    const text = err.stripped;
    expect(text).toMatch(/Download complete · 1 songs · 6 B/);
    expect(text).toContain("Skipped 1 already on disk");
    expect(readFileSync(join(libDir, "_singles", "Lone Trail.wav"), "utf8")).toBe("OLD");
    expect(process.exitCode).toBeUndefined();
  });

  it("no recorded sizes: progress labels show landed bytes, never a fake percentage", async () => {
    // wipe the sync-recorded sizes so the run has no estimate to draw from
    store.replaceAll({
      songs: [
        { ...song1, sizeBytes: null },
        { ...song2, sizeBytes: null },
      ],
      albums: [],
    });
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": unknownLengthOk("AUDIO1"),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });
    const updates: { fraction: number; label?: string }[] = [];
    const baseProgress = ui.progress;
    ui.progress = (label: string) => {
      const inner = baseProgress(label);
      return {
        update: (fraction: number, nextLabel?: string) => {
          updates.push(nextLabel === undefined ? { fraction } : { fraction, label: nextLabel });
          inner.update(fraction, nextLabel);
        },
        done: (message?: string) => inner.done(message),
        fail: (message: string) => inner.fail(message),
      };
    };

    await runDownload(
      { ...bothSongs, targets: ["101"], dir: libDir },
      store,
      ui,
    );

    expect(updates.length).toBeGreaterThan(0);
    for (const update of updates) {
      expect(update.label).toBeDefined();
      expect(update.label).toContain("Lone Trail");
      expect(update.label).not.toContain("%"); // no fake percentage
      expect(update.label).not.toMatch(/B \/ /); // no byte-ratio estimate to compare against
    }
    expect(updates.some((u) => u.label?.endsWith("6 B"))).toBe(true); // final landed bytes
  });

  it("overall progress bar: cumulative landed bytes against the recorded total", async () => {
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": ok("AUDIO1"),
      "https://cdn.example.com/audio/s102.wav": ok("AUDIO2"),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });
    const updates: { fraction: number; label?: string }[] = [];
    const baseProgress = ui.progress;
    ui.progress = (label: string) => {
      const inner = baseProgress(label);
      return {
        update: (fraction: number, nextLabel?: string) => {
          updates.push(nextLabel === undefined ? { fraction } : { fraction, label: nextLabel });
          inner.update(fraction, nextLabel);
        },
        done: (message?: string) => inner.done(message),
        fail: (message: string) => inner.fail(message),
      };
    };

    await runDownload({ ...bothSongs, dir: libDir }, store, ui);

    // total estimate = 6 + 6 = 12 B; the run ends fully landed
    const last = updates.at(-1);
    expect(last?.fraction).toBe(1);
    expect(last?.label).toMatch(/Sparkling Justice · 12 B \/ 12 B$/);
    // song 1's progress reports the run start, not a per-song 100%
    expect(updates.some((u) => u.label?.includes("Lone Trail · 6 B / 12 B"))).toBe(true);
  });

  it("apt-style estimate: to-be-downloaded bytes vs already-on-disk bytes", async () => {
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(join(libDir, "_singles", "Lone Trail.wav"), "OLD");
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s102.wav": ok("AUDIO2"),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, dir: libDir }, store, ui);

    const text = err.stripped;
    // song 101 already on disk (3-byte file) and skipped; song 102 still needed
    expect(text).toContain("Need to download 6 B (1 song)");
    expect(text).toContain("Already on disk: 3 B (1 song, skipped)");
    expect(readFileSync(join(libDir, "_singles", "Lone Trail.wav"), "utf8")).toBe("OLD");
  });

  it("no recorded sizes: count-only estimate with a sync hint, run still proceeds", async () => {
    store.replaceAll({
      songs: [
        { ...song1, sizeBytes: null },
        { ...song2, sizeBytes: null },
      ],
      albums: [],
    });
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": ok("AUDIO1"),
      "https://cdn.example.com/audio/s102.wav": ok("AUDIO2"),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, dir: libDir }, store, ui);

    const text = err.stripped;
    expect(text).toContain("Need to download 2 songs (size unknown — run sync to record sizes)");
    expect(text).toMatch(/Download complete · 2 songs · 12 B · \d+\.\d+s/);
    expect(process.exitCode).toBeUndefined();
  });

  it("bogus explicit --ffmpeg path is a hard error before any work, exit 1", async () => {
    const { fetchImpl, calls } = scriptedFetch({});
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });
    const bogus = join(dir, "no-such-ffmpeg");

    await runDownload({ ...bothSongs, dir: libDir, ffmpeg: bogus }, store, ui);

    expect(err.stripped).toContain(`--ffmpeg: no such file: ${bogus}`);
    expect(calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("ffmpeg unavailable: shows FFmpeg status and the extra-sidecar disk-usage hint", async () => {
    // PATH is emptied in beforeEach, so resolveFfmpeg falls back to wav mode.
    const { fetchImpl } = scriptedFetch({});
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, dir: libDir }, store, ui);

    const text = err.stripped;
    expect(text).toContain("FFmpeg: not found");
    expect(text).toContain("wav + sidecar metadata");
    expect(text).toContain("no FLAC conversion");
    expect(text).toContain("sidecars"); // extra metadata files → larger real footprint
    expect(text).toContain("disk usage");
  });

  it("ffmpeg available: shows binary + version and the FLAC size-differ hint, converts to .flac", async () => {
    const fakeFfmpeg = join(dir, "fake-ffmpeg");
    writeFileSync(
      fakeFfmpeg,
      `#!/bin/sh\nif [ "$1" = "-version" ]; then\n  echo "ffmpeg version 99.9-test fake"\n  exit 0\nfi\nout=""; for a in "$@"; do out="$a"; done\nprintf 'FAKEFLAC' > "$out"\nexit 0\n`,
    );
    chmodSync(fakeFfmpeg, 0o755);
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s101.wav": ok("AUDIO1"),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload(
      { ...bothSongs, targets: ["101"], dir: libDir, ffmpeg: fakeFfmpeg },
      store,
      ui,
    );

    const text = err.stripped;
    expect(text).toContain(`FFmpeg: ${fakeFfmpeg} (ffmpeg version 99.9-test fake)`);
    expect(text).toContain("converted to FLAC");
    expect(text).toContain("differ from the source wav");
    // conversion landed the .flac artifact (not the wav)
    expect(readFileSync(join(libDir, "_singles", "Lone Trail.flac"), "utf8")).toBe("FAKEFLAC");
  });

  it("--all: plans and downloads every Song not yet on disk, ignoring targets", async () => {
    // song 101 already on disk → only 102 is fetched
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(join(libDir, "_singles", "Lone Trail.wav"), "OLD");
    const { fetchImpl } = scriptedFetch({
      "https://cdn.example.com/audio/s102.wav": ok("AUDIO2"),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, targets: [], all: true, dir: libDir }, store, ui);

    const text = err.stripped;
    expect(text).toContain("1 songs selected");
    expect(text).toContain("Need to download 6 B (1 song)");
    expect(text).toMatch(/Download complete · 1 songs · 6 B · \d+\.\d+s/);
    expect(readFileSync(join(libDir, "_singles", "Sparkling Justice.wav"), "utf8")).toBe("AUDIO2");
    expect(process.exitCode).toBeUndefined();
  });

  it("--all with explicit targets is a hard error, nothing fetched", async () => {
    const { fetchImpl, calls } = scriptedFetch({});
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, all: true, dir: libDir }, store, ui);

    expect(err.stripped).toContain("--all cannot be combined with song targets");
    expect(calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("everything already on disk: says so, exits 0, downloads nothing", async () => {
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(join(libDir, "_singles", "Lone Trail.wav"), "OLD1");
    writeFileSync(join(libDir, "_singles", "Sparkling Justice.wav"), "OLD2");
    const { fetchImpl, calls } = scriptedFetch({});
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, dir: libDir }, store, ui);

    const text = err.stripped;
    expect(text).toContain("Nothing to download — all 2 songs already on disk");
    expect(calls).toEqual([]); // no fetch: the run was skipped entirely
    expect(process.exitCode).toBeUndefined();
  });

  it("--all with every Song already on disk: graceful no-op, exit 0", async () => {
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(join(libDir, "_singles", "Lone Trail.wav"), "OLD1");
    writeFileSync(join(libDir, "_singles", "Sparkling Justice.wav"), "OLD2");
    const { fetchImpl, calls } = scriptedFetch({});
    vi.stubGlobal("fetch", fetchImpl);
    const ui = createUI({ out, err, caps: nonInteractive });

    await runDownload({ ...bothSongs, targets: [], all: true, dir: libDir }, store, ui);

    const text = err.stripped;
    expect(text).toContain("Nothing to download — all 2 songs already on disk");
    expect(calls).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });
});
