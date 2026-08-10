/**
 * 下载流程纯逻辑(票 06):target 解析展开、专辑分组、确认面板多选状态、
 * 进度状态机(onSongEvent → 每曲状态 / 总进度 / 失败归类 / 重试列表)。
 * 全部无副作用、无终端调用,可单测。
 *
 * 输入目标语义与内核 resolveTargets 一致(apt 风格:CID → 专辑展开 →
 * glob / 模糊),本模块只做解析结果的后处理与展示态维护。
 */
import { resolveTargets } from "../../download/resolve.js";
import type { SongEvent } from "../../download/downloader.js";
import type { LibraryRow, Store } from "../../types.js";

// ---------- target 解析与专辑分组 ----------

/**
 * 输入串 → target 列表:按空白、半角逗号、全角逗号分隔,丢弃空段。
 * 多个 target 可混合 CID / glob / 模糊名称。
 */
export function parseTargets(input: string): string[] {
  return input.split(/[\s,，]+/).filter((target) => target.length > 0);
}

/** 一张专辑(或无专辑歌曲的"单曲"桶)及其曲目。 */
export interface AlbumGroup {
  /** 专辑 CID;无专辑歌曲统一归 "singles"。 */
  key: string;
  /** 专辑名;无专辑歌曲为空串,展示名由视图层填"单曲"。 */
  albumName: string;
  songs: LibraryRow[];
}

/** 组内排序:trackNumber 升序,null 最后,同号按名称。 */
function compareSongs(a: LibraryRow, b: LibraryRow): number {
  if (a.trackNumber === null && b.trackNumber === null) return a.name.localeCompare(b.name);
  if (a.trackNumber === null) return 1;
  if (b.trackNumber === null) return -1;
  if (a.trackNumber !== b.trackNumber) return a.trackNumber - b.trackNumber;
  return a.name.localeCompare(b.name);
}

/**
 * 按专辑分组:组顺序 = 各专辑在输入中的首次出现顺序;组内按曲目号排序。
 * 无专辑歌曲归入 key "singles" 的单组(与旧 CLI 的 groupByAlbum 语义一致)。
 */
export function groupSongs(rows: readonly LibraryRow[]): AlbumGroup[] {
  const groups = new Map<string, AlbumGroup>();
  for (const row of rows) {
    const key = row.albumCid ?? "singles";
    let group = groups.get(key);
    if (group === undefined) {
      group = { key, albumName: row.albumName ?? "", songs: [] };
      groups.set(key, group);
    }
    group.songs.push(row);
  }
  for (const group of groups.values()) group.songs.sort(compareSongs);
  return [...groups.values()];
}

/** 解析展开结果:专辑分组 + 平铺歌曲 + 零命中错误。 */
export interface DownloadPlan {
  groups: AlbumGroup[];
  /** 全部歌曲(顺序 = 组顺序,组内曲目号序;下载按此顺序)。 */
  songs: LibraryRow[];
  /** 零命中的 target(apt 风格:单个失败不阻断其余 target)。 */
  errors: { target: string; message: string }[];
}

/** 解析 target 并展开为专辑分组。 */
export function buildDownloadPlan(store: Store, targets: readonly string[]): DownloadPlan {
  const { songs, errors } = resolveTargets(store, targets);
  const groups = groupSongs(songs);
  return { groups, songs: groups.flatMap((group) => group.songs), errors };
}

// ---------- 确认面板多选状态 ----------

export interface ConfirmGroup {
  group: AlbumGroup;
  selected: boolean;
}

export interface ConfirmState {
  groups: ConfirmGroup[];
}

/** 默认全选。 */
export function initialConfirmState(plan: DownloadPlan): ConfirmState {
  return { groups: plan.groups.map((group) => ({ group, selected: true })) };
}

/** 切换一组(整组增减);越界返回原状态。 */
export function toggleGroup(state: ConfirmState, index: number): ConfirmState {
  if (index < 0 || index >= state.groups.length) return state;
  const groups = state.groups.slice();
  groups[index] = { ...groups[index]!, selected: !groups[index]!.selected };
  return { groups };
}

/** 全选 / 全不选。 */
export function toggleAll(state: ConfirmState, selected: boolean): ConfirmState {
  return { groups: state.groups.map((group) => ({ ...group, selected })) };
}

/** 勾选中的歌曲(顺序 = 组顺序,组内曲目号序)。 */
export function selectedSongs(state: ConfirmState): LibraryRow[] {
  return state.groups.flatMap((group) => (group.selected ? group.group.songs : []));
}

/** 勾选中的曲目数。 */
export function selectedCount(state: ConfirmState): number {
  return state.groups.reduce(
    (count, group) => count + (group.selected ? group.group.songs.length : 0),
    0,
  );
}

/** 全部曲目数(与 plan.songs.length 一致)。 */
export function totalCount(state: ConfirmState): number {
  return state.groups.reduce((count, group) => count + group.group.songs.length, 0);
}

// ---------- 进度状态机 ----------

/** 单曲生命周期:下载中 x% →(可选)封装中 → 完成 / 失败+原因。 */
export type SongPhase = "pending" | "downloading" | "converting" | "done" | "failed";

export interface SongRunState {
  song: LibraryRow;
  phase: SongPhase;
  /** 下载中已接收字节(每次 progress 事件刷新)。 */
  received: number;
  /** 下载总量;null = 服务器未声明长度。 */
  total: number | null;
  /** failed 时的原因(内核契约:failed 必带 error)。 */
  error: string | null;
}

export interface RunProgress {
  /** 本次运行的全部歌曲(重试运行 = 上一轮失败子集)。 */
  songs: SongRunState[];
}

/** 运行初始态:全部 pending。 */
export function initialRunState(songs: readonly LibraryRow[]): RunProgress {
  return {
    songs: songs.map((song) => ({
      song,
      phase: "pending",
      received: 0,
      total: null,
      error: null,
    })),
  };
}

/**
 * onSongEvent → 状态归约。事件语义(内核契约):
 * - phase "download" → 下载中;progress → 下载中 + 字节进度
 * - phase "convert" → 封装中(FLAC 路径)
 * - phase "done" / "failed"(必带 error)→ 终态
 * 未在本轮运行中的歌曲事件原样忽略。
 */
export function applySongEvent(state: RunProgress, event: SongEvent): RunProgress {
  const index = state.songs.findIndex((entry) => entry.song.cid === event.song.cid);
  if (index < 0) return state;
  const songs = state.songs.slice();
  const current = songs[index]!;
  if (event.type === "progress") {
    songs[index] = { ...current, phase: "downloading", received: event.received, total: event.total };
  } else {
    switch (event.phase) {
      case "download":
        songs[index] = { ...current, phase: "downloading" };
        break;
      case "convert":
        songs[index] = { ...current, phase: "converting" };
        break;
      case "done":
        songs[index] = { ...current, phase: "done", error: null };
        break;
      case "failed":
        songs[index] = { ...current, phase: "failed", error: event.error ?? null };
        break;
    }
  }
  return { songs };
}

/** 终态(完成/失败)曲数 —— 总进度条的分母为 songs.length。 */
export function doneCount(state: RunProgress): number {
  return state.songs.filter((entry) => entry.phase === "done" || entry.phase === "failed").length;
}

/** 进行中(下载中/封装中)曲数。 */
export function downloadingCount(state: RunProgress): number {
  return state.songs.filter(
    (entry) => entry.phase === "downloading" || entry.phase === "converting",
  ).length;
}

/** 本轮失败歌曲(顺序同本轮) —— 重试列表。 */
export function failedSongs(state: RunProgress): LibraryRow[] {
  return state.songs.filter((entry) => entry.phase === "failed").map((entry) => entry.song);
}

/** 本轮是否全部落定(无 pending / 下载中 / 封装中)。 */
export function isRunFinished(state: RunProgress): boolean {
  return state.songs.every((entry) => entry.phase === "done" || entry.phase === "failed");
}

/** 由失败歌曲构建下一轮重试运行;无失败返回 null。 */
export function nextRetryState(state: RunProgress): RunProgress | null {
  const failed = failedSongs(state);
  return failed.length === 0 ? null : initialRunState(failed);
}

/** 下载中百分比文本;total 未知或为 0 时返回 null(视图省略百分比)。 */
export function percentText(entry: SongRunState): string | null {
  if (entry.total === null || entry.total <= 0) return null;
  return `${Math.min(100, Math.floor((entry.received / entry.total) * 100))}%`;
}

/** 未决(非终态)曲目全部置失败 —— 整批运行意外抛出的兜底归类。 */
export function failPending(state: RunProgress, reason: string): RunProgress {
  return {
    songs: state.songs.map((entry) =>
      entry.phase === "pending" || entry.phase === "downloading" || entry.phase === "converting"
        ? { ...entry, phase: "failed", error: reason }
        : entry,
    ),
  };
}

// ---------- 失败归类 ----------

export type FailureKind = "network" | "ffmpeg" | "fs" | "other";

/**
 * 失败原因归类:网络/服务器错(HTTP 状态、fetch 失败、连接类)、
 * ffmpeg 错(启动失败 / 退出码非零)、文件系统错(ENOENT/EACCES/ENOSPC…)、
 * 其余。归类供失败汇总展示与重试判断。
 */
export function classifyError(reason: string): FailureKind {
  const text = reason.toLowerCase();
  if (text.startsWith("ffmpeg")) return "ffmpeg";
  if (
    /^http \d{3}/.test(text) ||
    text.includes("fetch failed") ||
    text.includes("empty response body") ||
    text.includes("network") ||
    text.includes("timeout") ||
    text.includes("econnreset") ||
    text.includes("econnrefused") ||
    text.includes("enotfound") ||
    text.includes("eai_again")
  ) {
    return "network";
  }
  if (
    text.includes("enoent") ||
    text.includes("eacces") ||
    text.includes("enospc") ||
    text.includes("eexist") ||
    text.includes("edquot") ||
    text.includes("errno")
  ) {
    return "fs";
  }
  return "other";
}

export interface FailureBreakdown {
  network: number;
  ffmpeg: number;
  fs: number;
  other: number;
}

/** 失败归类计数(视图据此渲染「网络 2 · 其他 1」式汇总)。 */
export function failureBreakdown(state: RunProgress): FailureBreakdown {
  const breakdown: FailureBreakdown = { network: 0, ffmpeg: 0, fs: 0, other: 0 };
  for (const entry of state.songs) {
    if (entry.phase !== "failed" || entry.error === null) continue;
    breakdown[classifyError(entry.error)] += 1;
  }
  return breakdown;
}
