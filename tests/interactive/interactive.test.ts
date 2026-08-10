import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type * as ClackPrompts from "@clack/prompts";

const clackMock = vi.hoisted(() => {
  const CANCELLED = Symbol("clack:cancel");
  return {
    CANCELLED,
    cancel: vi.fn(),
    isCancel: (value: unknown) => value === CANCELLED,
  };
});

vi.mock("@clack/prompts", async (importOriginal) => {
  const actual = await importOriginal<typeof ClackPrompts>();
  return { ...actual, cancel: clackMock.cancel, isCancel: clackMock.isCancel };
});

import {
  cancelOrExit,
  ffmpegGateCore,
  ffmpegWarnCore,
  groupByAlbum,
  isInteractive,
} from "../../src/interactive.js";
import type { LibraryRow } from "../../src/types.js";

function freshGateState() {
  return { prompted: false, allowed: false };
}

function makeRow(overrides: Partial<LibraryRow> & { cid: string }): LibraryRow {
  return {
    name: `Song ${overrides.cid}`,
    artists: ["MSR"],
    albumCid: null,
    albumName: null,
    trackNumber: null,
    sourceUrl: null,
    lyricUrl: null,
    hasMv: false,
    ...overrides,
  };
}

describe("isInteractive", () => {
  it("returns a boolean derived from the stdio TTY flags", () => {
    expect(isInteractive()).toBe(
      Boolean(process.stdout.isTTY && process.stdin.isTTY),
    );
  });
});

describe("cancelOrExit", () => {
  let exitSpy: MockInstance;

  beforeEach(() => {
    clackMock.cancel.mockClear();
    exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    exitSpy.mockRestore();
  });

  it("cancels and exits 130 on a clack cancel value", () => {
    cancelOrExit(clackMock.CANCELLED);
    expect(clackMock.cancel).toHaveBeenCalledWith("Cancelled.");
    expect(exitSpy).toHaveBeenCalledWith(130);
  });

  it("passes any other value through without side effects", () => {
    for (const value of [undefined, null, "song-cid", 42, { some: "value" }]) {
      cancelOrExit(value);
    }
    expect(clackMock.cancel).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
  });
});

describe("ffmpegGateCore", () => {
  it("returns true immediately when ffmpeg is resolved, without prompting", async () => {
    const confirm = vi.fn();
    await expect(
      ffmpegGateCore("/usr/bin/ffmpeg", { isTTY: true, confirm, state: freshGateState() }),
    ).resolves.toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("silently returns true when not a TTY", async () => {
    const confirm = vi.fn();
    await expect(
      ffmpegGateCore(undefined, { isTTY: false, confirm, state: freshGateState() }),
    ).resolves.toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("returns true when the user confirms on a TTY", async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    await expect(
      ffmpegGateCore(undefined, { isTTY: true, confirm, state: freshGateState() }),
    ).resolves.toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("returns false when the user declines", async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    await expect(
      ffmpegGateCore(undefined, { isTTY: true, confirm, state: freshGateState() }),
    ).resolves.toBe(false);
  });

  it("returns false when the prompt is cancelled (Ctrl-C)", async () => {
    const confirm = vi.fn().mockResolvedValue(clackMock.CANCELLED);
    await expect(
      ffmpegGateCore(undefined, { isTTY: true, confirm, state: freshGateState() }),
    ).resolves.toBe(false);
  });

  it("prompts at most once per state and reuses the decision", async () => {
    const state = freshGateState();
    const confirm = vi.fn().mockResolvedValue(true);
    await expect(ffmpegGateCore(undefined, { isTTY: true, confirm, state })).resolves.toBe(true);
    await expect(ffmpegGateCore(undefined, { isTTY: true, confirm, state })).resolves.toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("reuses a declined decision without re-prompting", async () => {
    const state = freshGateState();
    const confirm = vi.fn().mockResolvedValue(false);
    await expect(ffmpegGateCore(undefined, { isTTY: true, confirm, state })).resolves.toBe(false);
    await expect(ffmpegGateCore(undefined, { isTTY: true, confirm, state })).resolves.toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("ffmpegWarnCore", () => {
  it("stays silent when ffmpeg is resolved", () => {
    const warn = vi.fn();
    ffmpegWarnCore("/usr/bin/ffmpeg", { isTTY: true, warn });
    expect(warn).not.toHaveBeenCalled();
  });

  it("stays silent when not a TTY", () => {
    const warn = vi.fn();
    ffmpegWarnCore(undefined, { isTTY: false, warn });
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns once with the consequences and remediation on a TTY", () => {
    const warn = vi.fn();
    ffmpegWarnCore(undefined, { isTTY: true, warn });
    expect(warn).toHaveBeenCalledTimes(1);
    const message = warn.mock.calls[0]?.[0] as string;
    expect(message).toContain("title, artists, cover");
    expect(message).toContain("--ffmpeg <path>");
  });
});

describe("groupByAlbum", () => {
  it("groups rows by albumCid and collects no-album songs under Singles", () => {
    const groups = groupByAlbum([
      makeRow({ cid: "1", albumCid: "A1", albumName: "Album One" }),
      makeRow({ cid: "2", albumCid: "A2", albumName: "Album Two" }),
      makeRow({ cid: "3" }),
      makeRow({ cid: "4", albumCid: "A1", albumName: "Album One" }),
      makeRow({ cid: "5" }),
    ]);
    expect(groups.map((g) => g.key)).toEqual(["A1", "A2", "singles"]);
    const singles = groups[2];
    expect(singles?.albumName).toBe("Singles");
    expect(singles?.songs.map((s) => s.cid)).toEqual(["3", "5"]);
    expect(groups[0]?.albumName).toBe("Album One");
  });

  it("orders groups by first appearance in the input", () => {
    const groups = groupByAlbum([
      makeRow({ cid: "1", albumCid: "B", albumName: "B Album" }),
      makeRow({ cid: "2", albumCid: "A", albumName: "A Album" }),
      makeRow({ cid: "3", albumCid: "B", albumName: "B Album" }),
    ]);
    expect(groups.map((g) => g.key)).toEqual(["B", "A"]);
  });

  it("sorts songs within a group by trackNumber ascending, nulls last, ties by name", () => {
    const groups = groupByAlbum([
      makeRow({ cid: "t3", name: "Track Three", albumCid: "A", albumName: "A", trackNumber: 3 }),
      makeRow({ cid: "noTrackB", name: "Zeta", albumCid: "A", albumName: "A", trackNumber: null }),
      makeRow({ cid: "t1", name: "Track One", albumCid: "A", albumName: "A", trackNumber: 1 }),
      makeRow({ cid: "noTrackA", name: "Alpha", albumCid: "A", albumName: "A", trackNumber: null }),
      makeRow({ cid: "t2", name: "Track Two", albumCid: "A", albumName: "A", trackNumber: 1 }),
    ]);
    expect(groups[0]?.songs.map((s) => s.cid)).toEqual([
      "t1",
      "t2",
      "t3",
      "noTrackA",
      "noTrackB",
    ]);
  });

  it("defaults coverUrl to null without a coverUrlFor callback", () => {
    const groups = groupByAlbum([
      makeRow({ cid: "1", albumCid: "A", albumName: "A" }),
      makeRow({ cid: "2" }),
    ]);
    expect(groups.map((g) => g.coverUrl)).toEqual([null, null]);
  });

  it("takes the cover from the first song of each group via coverUrlFor", () => {
    const coverUrlFor = (row: LibraryRow) =>
      row.albumCid === null ? null : `https://cdn.example.com/${row.albumCid}/cover.jpg`;
    const groups = groupByAlbum(
      [
        makeRow({ cid: "1", albumCid: "A", albumName: "A" }),
        makeRow({ cid: "2", albumCid: "A", albumName: "A" }),
        makeRow({ cid: "3" }),
      ],
      { coverUrlFor },
    );
    expect(groups.map((g) => g.coverUrl)).toEqual([
      "https://cdn.example.com/A/cover.jpg",
      null,
    ]);
  });

  it("returns an empty array for empty input", () => {
    expect(groupByAlbum([])).toEqual([]);
  });
});
