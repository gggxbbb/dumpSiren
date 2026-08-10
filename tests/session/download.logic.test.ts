import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../../src/store/db.js";
import type { AlbumDetail, Snapshot, SongDetail, Store } from "../../src/types.js";
import {
  applySongEvent,
  buildDownloadPlan,
  classifyError,
  doneCount,
  downloadingCount,
  failPending,
  failedSongs,
  failureBreakdown,
  groupSongs,
  initialConfirmState,
  initialRunState,
  isRunFinished,
  nextRetryState,
  parseTargets,
  percentText,
  selectedCount,
  selectedSongs,
  toggleAll,
  toggleGroup,
  totalCount,
} from "../../src/session/views/download.logic.js";
import type { LibraryRow } from "../../src/types.js";

// ---------- 共享数据 ----------

const song1: SongDetail = {
  cid: "100",
  name: "毛茸茸大决战！",
  albumCid: "A1",
  artists: ["塞壬唱片-MSR"],
  sourceUrl: "https://cdn.example.com/s100.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
};

const song2: SongDetail = {
  cid: "101",
  name: "Sparkling Justice",
  albumCid: "A1",
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/s101.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
};

const song3: SongDetail = {
  cid: "102",
  name: "Lone Sparkling Trail",
  albumCid: null,
  artists: ["MSR"],
  sourceUrl: "https://cdn.example.com/s102.wav",
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
};

const album1: AlbumDetail = {
  cid: "A1",
  name: "Sparkling OST",
  artists: ["MSR"],
  coverUrl: "https://cdn.example.com/a1.png",
  coverDeUrl: "https://cdn.example.com/a1_de.png",
  intro: "intro",
  belong: "Arknights",
  songs: [
    { cid: "100", name: "毛茸茸大决战！", artists: ["塞壬唱片-MSR"] },
    { cid: "101", name: "Sparkling Justice", artists: ["MSR"] },
  ],
};

const snapshot: Snapshot = { songs: [song1, song2, song3], albums: [album1] };

function row(cid: string, name: string, albumCid: string | null, trackNumber: number | null): LibraryRow {
  return {
    cid,
    name,
    artists: ["MSR"],
    albumCid,
    albumName: albumCid === null ? null : "Some Album",
    trackNumber,
    sourceUrl: `https://cdn.example.com/${cid}.wav`,
    lyricUrl: null,
    hasMv: false,
  };
}

// ---------- parseTargets ----------

describe("parseTargets", () => {
  it("按空格分隔多个 target", () => {
    expect(parseTargets("A1 spark* 102")).toEqual(["A1", "spark*", "102"]);
  });

  it("支持半角与全角逗号分隔", () => {
    expect(parseTargets("A1,102，103")).toEqual(["A1", "102", "103"]);
  });

  it("丢弃空段与纯空白输入", () => {
    expect(parseTargets("  A1   102  ")).toEqual(["A1", "102"]);
    expect(parseTargets("   ")).toEqual([]);
    expect(parseTargets("")).toEqual([]);
  });
});

// ---------- groupSongs ----------

describe("groupSongs", () => {
  it("按专辑首次出现顺序分组,无专辑歌曲归入 singles", () => {
    const groups = groupSongs([
      row("102", "Lone", null, null),
      row("100", "Song A", "A1", 2),
      row("101", "Song B", "A1", 1),
    ]);
    expect(groups.map((g) => g.key)).toEqual(["singles", "A1"]);
    expect(groups[0]!.albumName).toBe("");
    expect(groups[0]!.songs.map((s) => s.cid)).toEqual(["102"]);
  });

  it("组内按 trackNumber 升序,null 最后", () => {
    const groups = groupSongs([
      row("100", "Song A", "A1", 2),
      row("104", "Song D", "A1", null),
      row("101", "Song B", "A1", 1),
      row("103", "Song C", "A1", 1),
    ]);
    expect(groups[0]!.songs.map((s) => s.cid)).toEqual(["101", "103", "100", "104"]);
  });
});

// ---------- buildDownloadPlan(经真实 store 走内核 resolveTargets)----------

describe("buildDownloadPlan", () => {
  let dir: string;
  let store: Store;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-dl-logic-"));
    store = openStore(join(dir, "test.db"));
    store.replaceAll(snapshot);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("专辑 CID 展开为曲目并分组,平铺顺序 = 组顺序", () => {
    const plan = buildDownloadPlan(store, ["A1"]);
    expect(plan.errors).toEqual([]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.key).toBe("A1");
    expect(plan.songs.map((s) => s.cid)).toEqual(["100", "101"]);
  });

  it("模糊 target 命中歌曲与专辑,零命中 target 提取为 errors 不阻断其余", () => {
    const plan = buildDownloadPlan(store, ["sparkling", "不存在的目标"]);
    expect(plan.errors).toEqual([
      { target: "不存在的目标", message: "Unable to locate target '不存在的目标'" },
    ]);
    // substring 命中 "Lone Sparkling Trail"(102)、"Sparkling Justice"(101),
    // 专辑 "Sparkling OST" 展开(100,101,去重);组内按曲目号排序 →
    // 平铺 = singles(102)+ A1 曲目号序(100,101)
    expect(plan.songs.map((s) => s.cid)).toEqual(["102", "100", "101"]);
  });

  it("全部零命中时 songs 为空、errors 齐备", () => {
    const plan = buildDownloadPlan(store, ["nope", "404"]);
    expect(plan.songs).toEqual([]);
    expect(plan.errors.map((e) => e.target)).toEqual(["nope", "404"]);
  });
});

// ---------- 确认面板状态 ----------

describe("确认面板状态", () => {
  // plan 只需分组结构(不走内核 resolve,这里手工构造)
  const realPlan = (() => {
    const groups = groupSongs([row("100", "Song A", "A1", 1), row("102", "Lone", null, null)]);
    return { groups, songs: groups.flatMap((g) => g.songs), errors: [] };
  })();

  it("初始全选", () => {
    const state = initialConfirmState(realPlan);
    expect(state.groups.every((g) => g.selected)).toBe(true);
    expect(selectedCount(state)).toBe(2);
    expect(totalCount(state)).toBe(2);
    expect(selectedSongs(state).map((s) => s.cid)).toEqual(["100", "102"]);
  });

  it("toggleGroup 整组增减,越界不改", () => {
    const state = initialConfirmState(realPlan);
    const off = toggleGroup(state, 0);
    expect(off.groups[0]!.selected).toBe(false);
    expect(selectedCount(off)).toBe(1);
    expect(selectedSongs(off).map((s) => s.cid)).toEqual(["102"]);
    // 原状态不变(纯函数)
    expect(selectedCount(state)).toBe(2);
    // 越界
    expect(toggleGroup(state, 5)).toBe(state);
    expect(toggleGroup(state, -1)).toBe(state);
  });

  it("toggleAll 全选/全不选", () => {
    const state = initialConfirmState(realPlan);
    const none = toggleAll(state, false);
    expect(selectedCount(none)).toBe(0);
    const all = toggleAll(none, true);
    expect(selectedCount(all)).toBe(2);
  });

  it("selectedSongs 顺序 = 组顺序,组内曲目号序", () => {
    const groups = groupSongs([
      row("102", "Lone", null, null),
      row("100", "Song B", "A1", 2),
      row("101", "Song A", "A1", 1),
    ]);
    const state = initialConfirmState({ groups, songs: groups.flatMap((g) => g.songs), errors: [] });
    expect(selectedSongs(state).map((s) => s.cid)).toEqual(["102", "101", "100"]);
  });
});

// ---------- 进度状态机 ----------

describe("进度状态机", () => {
  const songs = [
    row("100", "Song A", "A1", 1),
    row("101", "Song B", "A1", 2),
    row("102", "Lone", null, null),
  ];

  it("初始全部 pending,未开始", () => {
    const state = initialRunState(songs);
    expect(state.songs.every((s) => s.phase === "pending")).toBe(true);
    expect(doneCount(state)).toBe(0);
    expect(downloadingCount(state)).toBe(0);
    expect(isRunFinished(state)).toBe(false);
  });

  it("progress 事件 → 下载中 + 字节进度", () => {
    let state = initialRunState(songs);
    state = applySongEvent(state, {
      type: "progress",
      song: songs[0]!,
      received: 50,
      total: 100,
    });
    const entry = state.songs[0]!;
    expect(entry.phase).toBe("downloading");
    expect(entry.received).toBe(50);
    expect(entry.total).toBe(100);
    expect(percentText(entry)).toBe("50%");
    expect(downloadingCount(state)).toBe(1);
  });

  it("total 未知时 percentText 为 null", () => {
    let state = initialRunState(songs);
    state = applySongEvent(state, {
      type: "progress",
      song: songs[0]!,
      received: 10,
      total: null,
    });
    expect(percentText(state.songs[0]!)).toBe(null);
  });

  it("phase 事件:download → 下载中,convert → 封装中,done/failed → 终态", () => {
    let state = initialRunState(songs);
    state = applySongEvent(state, { type: "phase", song: songs[0]!, phase: "download" });
    expect(state.songs[0]!.phase).toBe("downloading");
    state = applySongEvent(state, { type: "phase", song: songs[0]!, phase: "convert" });
    expect(state.songs[0]!.phase).toBe("converting");
    state = applySongEvent(state, { type: "phase", song: songs[0]!, phase: "done" });
    expect(state.songs[0]!.phase).toBe("done");
    expect(doneCount(state)).toBe(1);
    state = applySongEvent(state, {
      type: "phase",
      song: songs[1]!,
      phase: "failed",
      error: "HTTP 500",
    });
    expect(state.songs[1]!.phase).toBe("failed");
    expect(state.songs[1]!.error).toBe("HTTP 500");
    expect(doneCount(state)).toBe(2);
    expect(failedSongs(state).map((s) => s.cid)).toEqual(["101"]);
    expect(isRunFinished(state)).toBe(false); // 102 仍 pending
  });

  it("done 后 error 清空", () => {
    let state = initialRunState(songs);
    state = applySongEvent(state, { type: "phase", song: songs[0]!, phase: "failed", error: "x" });
    state = applySongEvent(state, { type: "phase", song: songs[0]!, phase: "done" });
    expect(state.songs[0]!.phase).toBe("done");
    expect(state.songs[0]!.error).toBe(null);
  });

  it("未在本轮运行中的歌曲事件忽略", () => {
    const state = initialRunState(songs.slice(0, 1));
    const next = applySongEvent(state, {
      type: "phase",
      song: songs[2]!,
      phase: "failed",
      error: "x",
    });
    expect(next).toBe(state);
  });

  it("全部终态后 isRunFinished 为 true", () => {
    let state = initialRunState(songs);
    for (let i = 0; i < songs.length; i++) {
      state = applySongEvent(state, { type: "phase", song: songs[i]!, phase: "done" });
    }
    expect(isRunFinished(state)).toBe(true);
  });

  it("nextRetryState 由失败歌曲构建重试运行,无失败返回 null", () => {
    let state = initialRunState(songs);
    state = applySongEvent(state, { type: "phase", song: songs[0]!, phase: "done" });
    state = applySongEvent(state, { type: "phase", song: songs[1]!, phase: "failed", error: "x" });
    state = applySongEvent(state, { type: "phase", song: songs[2]!, phase: "failed", error: "y" });
    const retry = nextRetryState(state);
    expect(retry?.songs.map((s) => s.song.cid)).toEqual(["101", "102"]);
    expect(retry?.songs.every((s) => s.phase === "pending")).toBe(true);
    expect(failedSongs(state)).toHaveLength(2);
    const clean = initialRunState([songs[0]!]);
    expect(nextRetryState(clean)).toBe(null);
  });

  it("failPending 把未决曲目全部置失败", () => {
    let state = initialRunState(songs);
    state = applySongEvent(state, { type: "phase", song: songs[0]!, phase: "done" });
    state = applySongEvent(state, { type: "phase", song: songs[1]!, phase: "downloading" });
    const next = failPending(state, "boom");
    expect(next.songs.map((s) => s.phase)).toEqual(["done", "failed", "failed"]);
    expect(next.songs[1]!.error).toBe("boom");
  });
});

// ---------- 失败归类 ----------

describe("classifyError / failureBreakdown", () => {
  it("网络类:HTTP 状态、fetch 失败、连接重置", () => {
    expect(classifyError("HTTP 404")).toBe("network");
    expect(classifyError("HTTP 500")).toBe("network");
    expect(classifyError("fetch failed")).toBe("network");
    expect(classifyError("ECONNRESET")).toBe("network");
    expect(classifyError("empty response body")).toBe("network");
  });

  it("ffmpeg 类:启动失败与退出码非零", () => {
    expect(classifyError("ffmpeg failed to start: spawn ffmpeg ENOENT")).toBe("ffmpeg");
    expect(classifyError("ffmpeg exited 1: [libmp3lame] error")).toBe("ffmpeg");
  });

  it("文件系统类:ENOENT / ENOSPC 等", () => {
    expect(classifyError("ENOENT: no such file or directory")).toBe("fs");
    expect(classifyError("ENOSPC: no space left on device")).toBe("fs");
  });

  it("其余归 other", () => {
    expect(classifyError("no sourceUrl")).toBe("other");
    expect(classifyError("weird failure")).toBe("other");
  });

  it("failureBreakdown 按归类计数", () => {
    const songs = [
      row("100", "A", "A1", 1),
      row("101", "B", "A1", 2),
      row("102", "C", null, null),
      row("103", "D", null, null),
    ];
    let state = initialRunState(songs);
    state = applySongEvent(state, { type: "phase", song: songs[0]!, phase: "failed", error: "HTTP 503" });
    state = applySongEvent(state, { type: "phase", song: songs[1]!, phase: "failed", error: "ffmpeg exited 1" });
    state = applySongEvent(state, { type: "phase", song: songs[2]!, phase: "failed", error: "ENOSPC" });
    expect(failureBreakdown(state)).toEqual({ network: 1, ffmpeg: 1, fs: 1, other: 0 });
  });
});
