import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runVerify } from "../src/cli/commands/verify.js";
import { createUI, type UI } from "../src/cli/presentation/index.js";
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
  sizeBytes: 10,
};

const song2: SongDetail = {
  cid: "102",
  name: "Sparkling Justice",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/audio/s102.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: 20,
};

const song3: SongDetail = {
  cid: "103",
  name: "No Size",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/audio/s103.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
};

const song4: SongDetail = {
  cid: "104",
  name: "Converted",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/audio/s104.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: 30,
};

const song5: SongDetail = {
  cid: "105",
  name: "Missing Song",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/audio/s105.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: 40,
};

const fixture: Snapshot = { songs: [song1, song2, song3, song4, song5], albums: [] };

const caps = { interactive: false, prompts: false, color: false, unicode: true } as const;

describe("runVerify", () => {
  let dir: string;
  let libDir: string;
  let store: Store;
  let out: MemoryStream;
  let err: MemoryStream;
  let ui: UI;
  let savedExitCode: typeof process.exitCode;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-verify-"));
    libDir = join(dir, "library");
    store = openStore(join(dir, "siren.db"));
    store.replaceAll(fixture);
    out = new MemoryStream();
    err = new MemoryStream();
    ui = createUI({ out, err, caps });
    savedExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = savedExitCode as number | undefined;
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("classifies ok / missing / mismatch / unverified and exits 1 on problems", async () => {
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(join(libDir, "_singles", "Lone Trail.wav"), "0123456789"); // ok (10 == 10)
    writeFileSync(join(libDir, "_singles", "Sparkling Justice.wav"), "short"); // mismatch (5 != 20)
    writeFileSync(join(libDir, "_singles", "No Size.wav"), "abcdef"); // unverified (no sizeBytes)
    writeFileSync(join(libDir, "_singles", "Converted.flac"), "FAKEFLAC"); // unverified (flac)
    // song5 absent → missing

    await runVerify({ dir: libDir }, store, ui);

    const text = out.stripped;
    expect(text).toContain("5 songs checked");
    expect(text).toContain("OK: 1");
    expect(text).toContain("Missing: 1");
    expect(text).toContain("Size mismatch: 1");
    expect(text).toContain("Unverifiable (FLAC or no recorded size): 2");
    expect(text).toContain("missing: Missing Song (105)");
    expect(text).toContain("mismatch: Sparkling Justice (102)");
    expect(text).toContain("expected 20 B, found 5 B");
    expect(process.exitCode).toBe(1);
  });

  it("clean library exits 0", async () => {
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(join(libDir, "_singles", "Lone Trail.wav"), "0123456789"); // ok
    writeFileSync(join(libDir, "_singles", "Sparkling Justice.wav"), "01234567890123456789"); // ok
    writeFileSync(join(libDir, "_singles", "No Size.wav"), "abcdef"); // unverified (no sizeBytes)
    writeFileSync(join(libDir, "_singles", "Converted.flac"), "FAKEFLAC"); // unverified (flac)
    writeFileSync(
      join(libDir, "_singles", "Missing Song.wav"),
      "0123456789012345678901234567890123456789",
    ); // ok

    await runVerify({ dir: libDir }, store, ui);

    const text = out.stripped;
    expect(text).toContain("OK: 3");
    expect(text).toContain("Missing: 0");
    expect(text).toContain("Size mismatch: 0");
    expect(text).toContain("Unverifiable (FLAC or no recorded size): 2");
    expect(process.exitCode).toBeUndefined();
  });
});
