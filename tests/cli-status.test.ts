import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runStatus } from "../src/cli/commands/status.js";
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
  name: "Unmeasured",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/audio/s103.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
  sizeBytes: null,
};

const fixture: Snapshot = { songs: [song1, song2, song3], albums: [] };

describe("runStatus", () => {
  let dir: string;
  let libDir: string;
  let store: Store;
  let out: MemoryStream;
  let err: MemoryStream;
  let ui: UI;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-status-"));
    libDir = join(dir, "library");
    store = openStore(join(dir, "siren.db"));
    store.replaceAll(fixture);
    out = new MemoryStream();
    err = new MemoryStream();
    ui = createUI({ out, err, caps: { interactive: false, prompts: false, color: false, unicode: true } });
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports downloaded count, on-disk bytes, and the remaining size estimate", async () => {
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(join(libDir, "_singles", "Lone Trail.wav"), "0123456789"); // 10 bytes

    await runStatus({ dir: libDir }, store, ui);

    expect(err.stripped).toContain("Status");
    const text = out.stripped;
    expect(text).toContain("3 songs · 1 downloaded · 2 to go");
    expect(text).toContain("On disk: 10 B");
    expect(text).toContain("Remaining to download: 20 B");
    // the size-less song is excluded from the estimate, with a hint
    expect(err.stripped).toContain("1 missing song(s) with unknown size");
  });

  it("fully downloaded: zero to go, no remaining line", async () => {
    mkdirSync(join(libDir, "_singles"), { recursive: true });
    writeFileSync(join(libDir, "_singles", "Lone Trail.wav"), "0123456789");
    writeFileSync(join(libDir, "_singles", "Sparkling Justice.wav"), "01234567890123456789");
    writeFileSync(join(libDir, "_singles", "Unmeasured.wav"), "abcdef");

    await runStatus({ dir: libDir }, store, ui);

    const text = out.stripped;
    expect(text).toContain("3 songs · 3 downloaded · 0 to go");
    expect(text).toContain("On disk: 36 B"); // 10 + 20 + 6
    expect(text).not.toContain("Remaining to download");
  });
});
