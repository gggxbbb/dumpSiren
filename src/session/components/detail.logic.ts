/**
 * 详情面板纯逻辑(票 04):曲目多选状态机、下载状态标注、选中→下载列表构建。
 *
 * 不依赖 terminal-kit,可单测。组件(detail.ts)只做渲染与输入;多选集合、
 * 已下载判定(复用 downloader 的 targetPath 与一致的存在性语义)、外部注入的
 * 下载中/失败覆盖合并,全部在这层。
 */
import { targetPath } from "../../download/downloader.js";
import type { SongEvent } from "../../download/downloader.js";
import type { LibraryRow } from "../../types.js";

/** 曲目下载状态标注(详情面板行尾)。 */
export type TrackDownloadStatus = "none" | "downloaded" | "downloading" | "failed";

/** 详情面板里一行曲目的完整渲染输入。 */
export interface DetailTrackItem {
  cid: string;
  name: string;
  artists: readonly string[];
  status: TrackDownloadStatus;
  /** 仅 failed 时携带原因(可为空串)。 */
  error: string | null;
}

/**
 * 下载状态的外部覆盖(下载中/失败)。06 由 downloadSongs 的 onSongEvent 构建
 * (本票提供 applySongEvent 纯函数),经组件 updateStatus() 注入;本票的注入
 * 接口即此类型 + 组件 updateStatus 方法。
 */
export interface DownloadStatusOverrides {
  /** 下载中曲目 cid 集合。 */
  downloading: ReadonlySet<string>;
  /** 失败曲目 cid → 原因。 */
  failed: ReadonlyMap<string, string>;
}

/** 空覆盖:所有曲目按磁盘判定(已下载/未下载)。 */
export function emptyStatusOverrides(): DownloadStatusOverrides {
  return { downloading: new Set(), failed: new Map() };
}

/**
 * 已下载判定:与 downloader 的跳过判定完全一致 —— 该曲目的 wav 或 flac 目标
 * 任一已存在即视为已下载(对照 downloader.ts downloadOneWav/downloadOneFlac
 * 的 `!opts.force && (existsSync(path) || existsSync(otherPath))`)。
 * `exists` 注入以便单测不碰真实文件系统;组件缺省用 node:fs existsSync。
 */
export function isDownloaded(
  song: LibraryRow,
  dir: string,
  exists: (path: string) => boolean,
): boolean {
  return exists(targetPath(song, dir, "wav")) || exists(targetPath(song, dir, "flac"));
}

/**
 * 单曲状态合并,优先级:失败 > 下载中 > 已下载 > 未下载。
 */
export function trackStatusFor(
  song: LibraryRow,
  dir: string,
  exists: (path: string) => boolean,
  overrides: DownloadStatusOverrides = emptyStatusOverrides(),
): { status: TrackDownloadStatus; error: string | null } {
  const failedReason = overrides.failed.get(song.cid);
  if (failedReason !== undefined) return { status: "failed", error: failedReason };
  if (overrides.downloading.has(song.cid)) return { status: "downloading", error: null };
  if (isDownloaded(song, dir, exists)) return { status: "downloaded", error: null };
  return { status: "none", error: null };
}

/** 整张曲目列表 → 渲染行(逐曲带状态标注)。 */
export function buildTrackItems(
  tracks: readonly LibraryRow[],
  dir: string,
  exists: (path: string) => boolean,
  overrides: DownloadStatusOverrides = emptyStatusOverrides(),
): DetailTrackItem[] {
  return tracks.map((song) => {
    const { status, error } = trackStatusFor(song, dir, exists, overrides);
    return { cid: song.cid, name: song.name, artists: song.artists, status, error };
  });
}

/**
 * 06 接线:把 downloadSongs 的一条 onSongEvent 合并进状态覆盖(不可变,
 * 返回新对象,不改入参)。
 * - progress / phase download / convert → 下载中;
 * - phase done → 结束(移出下载中与失败);
 * - phase failed → 失败(带原因)。
 */
export function applySongEvent(
  overrides: DownloadStatusOverrides,
  event: SongEvent,
): DownloadStatusOverrides {
  const downloading = new Set(overrides.downloading);
  const failed = new Map(overrides.failed);
  if (event.type === "progress") {
    failed.delete(event.song.cid);
    downloading.add(event.song.cid);
    return { downloading, failed };
  }
  switch (event.phase) {
    case "download":
    case "convert":
      failed.delete(event.song.cid);
      downloading.add(event.song.cid);
      break;
    case "done":
      downloading.delete(event.song.cid);
      failed.delete(event.song.cid);
      break;
    case "failed":
      downloading.delete(event.song.cid);
      failed.set(event.song.cid, event.error ?? "");
      break;
  }
  return { downloading, failed };
}

// ---------- 多选状态机 ----------

/** 多选会话状态:当前选中曲目 cid 集合。 */
export interface DetailSelectionState {
  selected: ReadonlySet<string>;
}

/** 初始:空选中。 */
export function initialDetailSelection(): DetailSelectionState {
  return { selected: new Set() };
}

/** 空格:切换某曲目选中(不可变,返回新状态)。 */
export function toggleTrackSelection(
  state: DetailSelectionState,
  cid: string,
): DetailSelectionState {
  const next = new Set(state.selected);
  if (next.has(cid)) next.delete(cid);
  else next.add(cid);
  return { selected: next };
}

/** 全选:把给定曲目全部加入选中集合(空列表 → 原状态)。 */
export function selectAllTracks(
  state: DetailSelectionState,
  tracks: readonly { cid: string }[],
): DetailSelectionState {
  if (tracks.length === 0) return state;
  const next = new Set(state.selected);
  for (const t of tracks) next.add(t.cid);
  return { selected: next };
}

/** 全不选。 */
export function selectNoTracks(): DetailSelectionState {
  return initialDetailSelection();
}

/** 选中计数。 */
export function selectedCount(state: DetailSelectionState): number {
  return state.selected.size;
}

export function isTrackSelected(state: DetailSelectionState, cid: string): boolean {
  return state.selected.has(cid);
}

/** 全部曲目是否都已选中(空列表 → false)。 */
export function allTracksSelected(
  state: DetailSelectionState,
  tracks: readonly { cid: string }[],
): boolean {
  return tracks.length > 0 && tracks.every((t) => state.selected.has(t.cid));
}

/** 选中 → 下载请求列表:按曲目列表顺序,只保留选中的行。 */
export function buildDownloadList(
  state: DetailSelectionState,
  tracks: readonly LibraryRow[],
): LibraryRow[] {
  return tracks.filter((t) => state.selected.has(t.cid));
}

/**
 * 曲目列表滚动:让选中行保持在可视区内。
 * 返回新的滚动偏移;选中行本就在可视区内时返回原值。
 */
export function scrollOffsetFor(
  selectedIndex: number,
  currentOffset: number,
  capacity: number,
): number {
  if (capacity <= 0) return 0;
  if (selectedIndex < currentOffset) return Math.max(0, selectedIndex);
  if (selectedIndex >= currentOffset + capacity) {
    return Math.max(0, selectedIndex - capacity + 1);
  }
  return currentOffset;
}
