import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { targetPath } from "../../src/download/downloader.js";
import {
  allTracksSelected,
  applySongEvent,
  buildDownloadList,
  buildTrackItems,
  emptyStatusOverrides,
  initialDetailSelection,
  isDownloaded,
  isTrackSelected,
  scrollOffsetFor,
  selectAllTracks,
  selectNoTracks,
  selectedCount,
  toggleTrackSelection,
  trackStatusFor,
} from "../../src/session/components/detail.logic.js";
import type { LibraryRow } from "../../src/types.js";

function row(cid: string, name = `歌 ${cid}`, albumName = "专辑A", trackNumber = 1): LibraryRow {
  return {
    cid,
    name,
    artists: ["MSR"],
    albumCid: "al1",
    albumName,
    trackNumber,
    sourceUrl: "https://example.com/a.mp3",
    lyricUrl: null,
    hasMv: false,
  };
}

describe("isDownloaded(targetPath 复用)", () => {
  it("查询的就是 downloader 的 wav 与 flac 两个目标路径", () => {
    const song = row("t1", "歌一", "专辑A", 7);
    const dir = "/dl";
    const queried: string[] = [];
    const exists = (p: string): boolean => {
      queried.push(p);
      return false;
    };
    expect(isDownloaded(song, dir, exists)).toBe(false);
    expect(queried).toEqual([targetPath(song, dir, "wav"), targetPath(song, dir, "flac")]);
  });

  it("wav 已存在时短路,不再查询 flac(与 downloader 跳过判定一致)", () => {
    const song = row("t1", "歌一", "专辑A", 1);
    const dir = "/dl";
    const wav = targetPath(song, dir, "wav");
    const queried: string[] = [];
    const exists = (p: string): boolean => {
      queried.push(p);
      return p === wav;
    };
    expect(isDownloaded(song, dir, exists)).toBe(true);
    expect(queried).toEqual([wav]);
  });

  it("无专辑名的曲目走 _singles 目录", () => {
    const song = row("t1", "单曲", null, 0);
    const dir = "/dl";
    const queried: string[] = [];
    isDownloaded(song, dir, (p) => {
      queried.push(p);
      return false;
    });
    expect(queried[0]).toBe(targetPath(song, dir, "wav"));
    expect(queried[0]).toContain("_singles");
  });

  it("真实文件系统:目标文件存在即判定已下载", () => {
    const dir = mkdtempSync(join(tmpdir(), "detail-logic-"));
    const withWav = row("t1", "歌一", "专辑A", 1);
    const wavPath = targetPath(withWav, dir, "wav");
    mkdirSync(dirname(wavPath), { recursive: true });
    writeFileSync(wavPath, "x");
    expect(isDownloaded(withWav, dir, existsSync)).toBe(true);

    const withFlac = row("t2", "歌二", "专辑B", 2);
    const flacPath = targetPath(withFlac, dir, "flac");
    mkdirSync(dirname(flacPath), { recursive: true });
    writeFileSync(flacPath, "x");
    expect(isDownloaded(withFlac, dir, existsSync)).toBe(true);

    const nothing = row("t3", "歌三", "专辑C", 3);
    expect(isDownloaded(nothing, dir, existsSync)).toBe(false);
  });
});

describe("trackStatusFor / buildTrackItems(状态标注)", () => {
  it("优先级:失败 > 下载中 > 已下载 > 未下载", () => {
    const song = row("t1");
    expect(trackStatusFor(song, "/dl", () => false, emptyStatusOverrides()).status).toBe("none");
    expect(trackStatusFor(song, "/dl", () => true, emptyStatusOverrides()).status).toBe("downloaded");
    const downloading = { downloading: new Set(["t1"]), failed: new Map<string, string>() };
    expect(trackStatusFor(song, "/dl", () => true, downloading).status).toBe("downloading");
    const failed = { downloading: new Set(["t1"]), failed: new Map([["t1", "boom"]]) };
    const result = trackStatusFor(song, "/dl", () => true, failed);
    expect(result.status).toBe("failed");
    expect(result.error).toBe("boom");
  });

  it("buildTrackItems:逐曲标注状态与失败原因", () => {
    const tracks = [row("t1"), row("t2"), row("t3")];
    const [t1] = tracks;
    const exists = (p: string): boolean => p === targetPath(t1 as LibraryRow, "/dl", "wav");
    const overrides = { downloading: new Set(["t2"]), failed: new Map([["t3", "原因"]]) };
    const items = buildTrackItems(tracks, "/dl", exists, overrides);
    expect(items.map((i) => i.status)).toEqual(["downloaded", "downloading", "failed"]);
    expect(items[2]?.error).toBe("原因");
    expect(items[2]?.artists).toEqual(["MSR"]);
  });
});

describe("applySongEvent(06 事件注入接口)", () => {
  const song = row("t1");

  it("progress → 下载中", () => {
    const next = applySongEvent(emptyStatusOverrides(), {
      type: "progress",
      song,
      received: 1,
      total: 10,
    });
    expect(next.downloading.has("t1")).toBe(true);
  });

  it("phase download/convert → 下载中", () => {
    for (const phase of ["download", "convert"] as const) {
      const next = applySongEvent(emptyStatusOverrides(), { type: "phase", song, phase });
      expect(next.downloading.has("t1")).toBe(true);
    }
  });

  it("phase failed → 失败带原因,移出下载中", () => {
    const started = applySongEvent(emptyStatusOverrides(), { type: "phase", song, phase: "download" });
    const failed = applySongEvent(started, { type: "phase", song, phase: "failed", error: "boom" });
    expect(failed.downloading.has("t1")).toBe(false);
    expect(failed.failed.get("t1")).toBe("boom");
  });

  it("phase done → 清除下载中与失败", () => {
    const failed = applySongEvent(emptyStatusOverrides(), {
      type: "phase",
      song,
      phase: "failed",
      error: "boom",
    });
    const done = applySongEvent(failed, { type: "phase", song, phase: "done" });
    expect(done.downloading.has("t1")).toBe(false);
    expect(done.failed.has("t1")).toBe(false);
  });

  it("不可变:不修改入参覆盖", () => {
    const before = emptyStatusOverrides();
    applySongEvent(before, { type: "phase", song, phase: "download" });
    applySongEvent(before, { type: "phase", song, phase: "failed", error: "x" });
    expect(before.downloading.size).toBe(0);
    expect(before.failed.size).toBe(0);
  });
});

describe("多选状态机", () => {
  it("初始空选中,计数 0", () => {
    const s = initialDetailSelection();
    expect(selectedCount(s)).toBe(0);
    expect(isTrackSelected(s, "t1")).toBe(false);
  });

  it("空格切换:加入 / 再切换移除", () => {
    let s = initialDetailSelection();
    s = toggleTrackSelection(s, "t1");
    expect(selectedCount(s)).toBe(1);
    expect(isTrackSelected(s, "t1")).toBe(true);
    s = toggleTrackSelection(s, "t1");
    expect(selectedCount(s)).toBe(0);
    expect(isTrackSelected(s, "t1")).toBe(false);
  });

  it("全选:保留既有选中并加入全部曲目;空列表返回原状态", () => {
    let s = initialDetailSelection();
    s = toggleTrackSelection(s, "t0");
    s = selectAllTracks(s, [row("t1"), row("t2")]);
    expect(selectedCount(s)).toBe(3);
    const untouched = selectAllTracks(s, []);
    expect(untouched.selected).toBe(s.selected);
  });

  it("allTracksSelected:全部选中为 true,空列表为 false", () => {
    const tracks = [row("t1"), row("t2")];
    let s = selectAllTracks(initialDetailSelection(), tracks);
    expect(allTracksSelected(s, tracks)).toBe(true);
    s = toggleTrackSelection(s, "t1");
    expect(allTracksSelected(s, tracks)).toBe(false);
    expect(allTracksSelected(initialDetailSelection(), [])).toBe(false);
  });

  it("全不选", () => {
    let s = selectAllTracks(initialDetailSelection(), [row("t1"), row("t2")]);
    s = selectNoTracks();
    expect(selectedCount(s)).toBe(0);
  });
});

describe("buildDownloadList(选中 → 下载请求)", () => {
  it("按曲目列表顺序只保留选中的行", () => {
    const tracks = [row("t1"), row("t2"), row("t3")];
    let s = initialDetailSelection();
    s = toggleTrackSelection(s, "t3");
    s = toggleTrackSelection(s, "t1");
    expect(buildDownloadList(s, tracks).map((t) => t.cid)).toEqual(["t1", "t3"]);
  });

  it("空选中 → 空数组", () => {
    const tracks = [row("t1"), row("t2")];
    expect(buildDownloadList(initialDetailSelection(), tracks)).toEqual([]);
  });
});

describe("scrollOffsetFor(列表滚动)", () => {
  it("选中行已在可视区内 → 偏移不变", () => {
    expect(scrollOffsetFor(2, 1, 5)).toBe(1);
  });

  it("选中行在可视区之上 → 滚到选中行", () => {
    expect(scrollOffsetFor(1, 4, 5)).toBe(1);
  });

  it("选中行在可视区之下 → 滚到选中行可见", () => {
    expect(scrollOffsetFor(7, 1, 5)).toBe(3);
  });

  it("容量 <= 0 → 0", () => {
    expect(scrollOffsetFor(3, 2, 0)).toBe(0);
  });
});
