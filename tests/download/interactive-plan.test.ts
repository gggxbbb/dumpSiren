import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type * as ClackPrompts from "@clack/prompts";

const clackMock = vi.hoisted(() => {
  const CANCELLED = Symbol("clack:cancel");
  return {
    CANCELLED,
    cancel: vi.fn(),
    isCancel: (value: unknown) => value === CANCELLED,
    groupMultiselect: vi.fn(),
    confirm: vi.fn(),
  };
});

vi.mock("@clack/prompts", async (importOriginal) => {
  const actual = await importOriginal<typeof ClackPrompts>();
  return {
    ...actual,
    cancel: clackMock.cancel,
    isCancel: clackMock.isCancel,
    groupMultiselect: clackMock.groupMultiselect,
    confirm: clackMock.confirm,
  };
});

import {
  buildPlanMultiselect,
  confirmRetry,
  progressTitle,
  promptPlanSelection,
  runDownloadTasks,
  songOptionLabel,
  summaryLine,
} from "../../src/download/interactive-plan.js";
import type { DownloadResult } from "../../src/download/downloader.js";
import type { LibraryRow } from "../../src/types.js";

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

function makeResult(overrides: Partial<DownloadResult> & { cid: string }): DownloadResult {
  return { path: `/lib/${overrides.cid}.wav`, status: "downloaded", ...overrides };
}

describe("songOptionLabel", () => {
  it("pads the track number and joins artists", () => {
    const row = makeRow({ cid: "123", name: "Operation Blade", artists: ["MSR", "Obadiah"], trackNumber: 3 });
    expect(songOptionLabel(row)).toBe("123  03  Operation Blade — MSR, Obadiah");
  });

  it("uses -- for a missing track number", () => {
    const row = makeRow({ cid: "9", name: "Single", artists: ["MSR"] });
    expect(songOptionLabel(row)).toBe("9  --  Single — MSR");
  });
});

describe("buildPlanMultiselect", () => {
  it("groups by album with group order following first appearance", () => {
    const rows = [
      makeRow({ cid: "a1", albumCid: "A", albumName: "Album A", trackNumber: 1 }),
      makeRow({ cid: "b1", albumCid: "B", albumName: "Album B", trackNumber: 2 }),
      makeRow({ cid: "a2", albumCid: "A", albumName: "Album A", trackNumber: 2 }),
      makeRow({ cid: "s1", name: "Loose" }),
    ];
    const { options } = buildPlanMultiselect(rows);
    expect(Object.keys(options)).toEqual(["Album A", "Album B", "Singles"]);
    expect(options["Album A"]?.map((o) => o.value.cid)).toEqual(["a1", "a2"]);
    expect(options["Album B"]?.map((o) => o.value.cid)).toEqual(["b1"]);
    expect(options["Singles"]?.map((o) => o.value.cid)).toEqual(["s1"]);
    expect(options["Album A"]?.[0]?.label).toBe("a1  01  Song a1 — MSR");
  });

  it("selects every song by default", () => {
    const rows = [
      makeRow({ cid: "a1", albumCid: "A", albumName: "Album A", trackNumber: 2 }),
      makeRow({ cid: "a2", albumCid: "A", albumName: "Album A", trackNumber: 1 }),
      makeRow({ cid: "s1" }),
    ];
    const { initialValues } = buildPlanMultiselect(rows);
    // groupByAlbum sorts within a group by trackNumber: a2 before a1.
    expect(initialValues.map((r) => r.cid)).toEqual(["a2", "a1", "s1"]);
  });

  it("disambiguates two albums sharing a name", () => {
    const rows = [
      makeRow({ cid: "a1", albumCid: "A", albumName: "Same", trackNumber: 1 }),
      makeRow({ cid: "b1", albumCid: "B", albumName: "Same", trackNumber: 1 }),
    ];
    const { options } = buildPlanMultiselect(rows);
    expect(Object.keys(options)).toEqual(["Same", "Same [B]"]);
  });
});

describe("progressTitle", () => {
  it("renders a floored percentage when the total is known", () => {
    expect(progressTitle("Song", 419, 1000)).toBe("Song — 41%");
  });

  it("clamps at 100%", () => {
    expect(progressTitle("Song", 1500, 1000)).toBe("Song — 100%");
  });

  it("renders MB with one decimal when the total is unknown", () => {
    expect(progressTitle("Song", 1_500_000, null)).toBe("Song — 1.5 MB");
  });
});

describe("summaryLine", () => {
  it("counts every outcome", () => {
    const results = [
      makeResult({ cid: "a" }),
      makeResult({ cid: "b", status: "skipped" }),
      makeResult({ cid: "c", status: "failed", error: "boom" }),
      makeResult({ cid: "d", status: "failed", error: "bang" }),
    ];
    expect(summaryLine(results)).toBe("1 downloaded, 1 skipped, 2 failed (of 4)");
  });

  it("omits zero-count outcomes", () => {
    const results = [makeResult({ cid: "a" }), makeResult({ cid: "b" })];
    expect(summaryLine(results)).toBe("2 downloaded (of 2)");
  });
});

describe("promptPlanSelection", () => {
  let exitSpy: MockInstance;

  beforeEach(() => {
    clackMock.groupMultiselect.mockReset();
    clackMock.cancel.mockClear();
    exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    exitSpy.mockRestore();
  });

  it("passes grouped options, default-all initialValues, and required:false", async () => {
    const rows = [
      makeRow({ cid: "a1", albumCid: "A", albumName: "Album A", trackNumber: 1 }),
      makeRow({ cid: "s1" }),
    ];
    clackMock.groupMultiselect.mockResolvedValue([rows[0]]);
    const picked = await promptPlanSelection(rows);
    expect(picked).toEqual([rows[0]]);
    const call = clackMock.groupMultiselect.mock.calls[0]![0] as {
      options: Record<string, { value: LibraryRow }[]>;
      initialValues: LibraryRow[];
      required: boolean;
    };
    expect(Object.keys(call.options)).toEqual(["Album A", "Singles"]);
    expect(call.initialValues.map((r) => r.cid)).toEqual(["a1", "s1"]);
    expect(call.required).toBe(false);
  });

  it("exits 130 on Ctrl-C", async () => {
    clackMock.groupMultiselect.mockResolvedValue(clackMock.CANCELLED);
    await promptPlanSelection([makeRow({ cid: "a1" })]);
    expect(exitSpy).toHaveBeenCalledWith(130);
  });
});

describe("confirmRetry", () => {
  let exitSpy: MockInstance;

  beforeEach(() => {
    clackMock.confirm.mockReset();
    clackMock.cancel.mockClear();
    exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    exitSpy.mockRestore();
  });

  it("is true only on an explicit yes", async () => {
    clackMock.confirm.mockResolvedValue(true);
    expect(await confirmRetry(2)).toBe(true);
    clackMock.confirm.mockResolvedValue(false);
    expect(await confirmRetry(2)).toBe(false);
    expect(clackMock.confirm.mock.calls[0]![0]).toEqual({ message: "Retry 2 failed?" });
  });

  it("exits 130 on Ctrl-C", async () => {
    clackMock.confirm.mockResolvedValue(clackMock.CANCELLED);
    await confirmRetry(1);
    expect(exitSpy).toHaveBeenCalledWith(130);
  });
});

describe("runDownloadTasks", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-tasks-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const okSong = makeRow({ cid: "ok1", name: "Good", sourceUrl: "https://cdn.example.com/good.wav" });
  const badSong = makeRow({ cid: "bad1", name: "Bad", sourceUrl: "https://cdn.example.com/bad.wav" });

  function scriptedFetch() {
    return (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("bad")) return new Response("nope", { status: 500 });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("AUDIO"));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-length": "5" } });
    }) as typeof fetch;
  }

  it("settles every task and reports per-Song results", async () => {
    const results = await runDownloadTasks([okSong, badSong], {
      dir,
      lyric: false,
      fetchImpl: scriptedFetch(),
    });
    const byCid = new Map(results.map((r) => [r.cid, r]));
    expect(byCid.get("ok1")?.status).toBe("downloaded");
    expect(byCid.get("bad1")?.status).toBe("failed");
    expect(byCid.get("bad1")?.error).toContain("500");
  });

  it("renders an existing target as skipped on a rerun", async () => {
    await runDownloadTasks([okSong], { dir, lyric: false, fetchImpl: scriptedFetch() });
    const second = await runDownloadTasks([okSong], { dir, lyric: false, fetchImpl: scriptedFetch() });
    expect(second[0]?.status).toBe("skipped");
  });
});
