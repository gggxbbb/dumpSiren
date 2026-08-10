/**
 * 下载进度面板(票 06):全屏 总进度条(terminal-kit progressBar)+ 逐曲状态列表。
 *
 * - 顶部(无 ffmpeg 时)常驻警示条(warning.noFfmpeg)。
 * - 总进度条 = 完成数/总数(内核每曲终态即 done/failed)。
 * - 逐曲列表:下载中 x% / 封装中 / 完成 / 失败+原因,由 onSongEvent 驱动;
 *   大批量时只显示尾部窗口并逐行 diff 重绘,不整屏刷。
 * - 底部操作:运行中 [C] 取消剩余;结束后有失败 [R] 重试失败项;Esc 返回。
 *   全部完成 → 短暂提示后自动 onExit(回主屏)。
 *
 * 取消语义(与主屏 sync 取消一致):内核 downloadSongs 不可中止,「取消剩余」
 * 即放弃监视、后台继续收尾 —— 续传由 .part 控制文件保证(spec);面板销毁后
 * 迟到事件与运行完成回调全部被守卫忽略。
 */
import type { Terminal } from "terminal-kit";
import type { DownloadOptions, DownloadResult, SpawnImpl } from "../../download/downloader.js";
import { downloadSongs } from "../../download/downloader.js";
import type { LibraryRow } from "../../types.js";
import { STRINGS } from "../strings.js";
import { truncateByDisplayWidth } from "./grid.logic.js";
import {
  applySongEvent,
  doneCount,
  downloadingCount,
  failPending,
  failedSongs,
  initialRunState,
  isRunFinished,
  percentText,
  type RunProgress,
} from "../views/download.logic.js";

export interface ProgressPanelOptions {
  term: Terminal;
  /** 首次运行的歌曲。 */
  songs: readonly LibraryRow[];
  /** ffmpeg 解析结果;undefined → 顶部常驻警示条 + wav 路径。 */
  ffmpeg: string | undefined;
  /** 下载目录(downloadSongs 必填)。 */
  dir: string;
  force?: boolean;
  lyric?: boolean;
  coverUrlFor?: (song: LibraryRow) => string | null;
  fetchImpl?: typeof fetch;
  spawnImpl?: SpawnImpl;
  /** 面板结束(全部完成自动返回 / 用户放弃 / 取消剩余)→ 回主屏。 */
  onExit(): void;
}

export interface ProgressPanel {
  render(): void;
  focus(): void;
  destroy(): void;
  /** 启动一次下载运行(重试时传入失败子集)。 */
  start(songs: readonly LibraryRow[]): void;
}

type PanelMode = "running" | "idle" | "finished";

const BAR_Y = 3;
const LIST_TOP = 4;
/** 完成后自动回主屏的停留时长(ms)。 */
const FINISH_DELAY_MS = 900;

/** terminal-kit markup 中 ^ 是转义符,展示用户内容前必须双写。 */
function escapeCaret(text: string): string {
  return text.replace(/\^/g, "^^");
}

export function createProgressPanel(opts: ProgressPanelOptions): ProgressPanel {
  const { term } = opts;
  let run: RunProgress = initialRunState(opts.songs);
  let mode: PanelMode = "running";
  let focused = false;
  let destroyed = false;
  let keyListenerAttached = false;
  let bar: Terminal.ProgressBarController | null = null;
  let barWidth = 0;
  let lastBarDone = -1;
  let finishTimer: ReturnType<typeof setTimeout> | null = null;
  /** 运行序号:取消/销毁后迟到的完成回调与事件据此忽略。 */
  let runSeq = 0;
  /** 逐曲区已渲染行(逐行 diff 用);长度随终端高度变化。 */
  let prevLines: string[] = [];

  function clearFinishTimer(): void {
    if (finishTimer !== null) {
      clearTimeout(finishTimer);
      finishTimer = null;
    }
  }

  /** 总进度条:同步模式 + 固定 y,只在 update 时重绘;宽度随终端变化时重建。 */
  function ensureBar(): void {
    const width = Math.max(10, term.width - 2);
    if (bar !== null && barWidth === width) return;
    if (bar !== null) {
      bar.stop();
      bar = null;
      term.moveTo(1, BAR_Y).eraseLine();
    }
    barWidth = width;
    bar = term.progressBar({
      y: BAR_Y,
      x: 1,
      width,
      percent: true,
      syncMode: true,
      title: STRINGS.download.totalProgress,
    });
  }

  function updateBar(): void {
    const total = run.songs.length;
    const done = doneCount(run);
    bar?.update({
      progress: total > 0 ? done / total : 0,
      title: `${STRINGS.download.totalProgress} ${done}/${total}`,
    });
  }

  /** 单行显示(含样式 markup);内容按终端宽度截断。 */
  function lineFor(entry: RunProgress["songs"][number]): string {
    const maxContent = Math.max(1, term.width - 4);
    let color = "^K";
    let content: string;
    switch (entry.phase) {
      case "pending":
        content = `· ${entry.song.name}`;
        break;
      case "downloading":
        color = "^C";
        content = STRINGS.download.downloading(entry.song.name, percentText(entry));
        break;
      case "converting":
        color = "^Y";
        content = STRINGS.download.converting(entry.song.name);
        break;
      case "done":
        color = "^G";
        content = STRINGS.download.done(entry.song.name);
        break;
      case "failed":
        color = "^R";
        content = STRINGS.download.failed(entry.song.name, entry.error ?? "");
        break;
    }
    return `${color}${truncateByDisplayWidth(escapeCaret(content), maxContent)}`;
  }

  /** 逐曲列表:尾部窗口 + 逐行 diff 重绘。 */
  function renderSongList(): void {
    const listHeight = Math.max(1, term.height - LIST_TOP - 2);
    if (prevLines.length !== listHeight) {
      for (let y = 0; y < prevLines.length; y++) term.moveTo(1, LIST_TOP + y).eraseLine();
      prevLines = new Array<string>(listHeight).fill("");
    }
    const windowStart = Math.max(0, run.songs.length - listHeight);
    const lines = run.songs.slice(windowStart).map(lineFor);
    for (let i = 0; i < listHeight; i++) {
      const line = lines[i] ?? "";
      if (prevLines[i] === line) continue;
      prevLines[i] = line;
      term.moveTo(1, LIST_TOP + i).eraseLine();
      term(line);
    }
  }

  /** 状态行(倒数第 2 行)与操作提示行(末行)。 */
  function renderFooter(): void {
    const statusY = term.height - 1;
    const hintY = term.height;
    term.moveTo(1, statusY).eraseLine();
    term.moveTo(1, hintY).eraseLine();
    if (mode === "finished") {
      term(`^G${STRINGS.download.finished}`);
      term.moveTo(1, hintY)(`^K${STRINGS.download.finishing}`);
      return;
    }
    const failed = run.songs.filter((entry) => entry.phase === "failed").length;
    term(
      `^K${STRINGS.download.progressStatus(
        doneCount(run),
        run.songs.length,
        downloadingCount(run),
        failed,
      )}`,
    );
    if (mode === "running") {
      term.moveTo(1, hintY)(`^K${STRINGS.download.runningHint}`);
    } else {
      term.moveTo(1, hintY)(`^K${STRINGS.download.idleHint}`);
    }
  }

  /** 顶部:标题 + 无 ffmpeg 常驻警示条。 */
  function renderHeader(): void {
    term.moveTo(1, 1).eraseLine()(`^+^W${STRINGS.download.progressTitle}`);
    term.moveTo(1, 2).eraseLine();
    if (opts.ffmpeg === undefined) {
      term(`^#^W^+^r${truncateByDisplayWidth(STRINGS.warning.noFfmpeg, term.width - 1)}`);
    }
  }

  /** 全量重绘(进入面板 / resize / 模式切换)。 */
  function render(): void {
    if (destroyed) return;
    term.clear();
    renderHeader();
    ensureBar();
    updateBar();
    renderSongList();
    renderFooter();
  }

  /** 高频路径(每曲进度事件):只刷 进度条(终态变化时)与逐曲区。 */
  function renderProgress(): void {
    if (destroyed) return;
    const done = doneCount(run);
    if (done !== lastBarDone) {
      lastBarDone = done;
      updateBar();
    }
    renderSongList();
    renderFooter();
  }

  function onRunComplete(results: readonly DownloadResult[]): void {
    if (destroyed) return;
    const hasFailed = results.some((result) => result.status === "failed");
    if (hasFailed) {
      mode = "idle";
      render();
      return;
    }
    mode = "finished";
    render();
    clearFinishTimer();
    finishTimer = setTimeout(() => {
      finishTimer = null;
      if (!destroyed) opts.onExit();
    }, FINISH_DELAY_MS);
  }

  /** 启动一次下载运行;每曲失败在内核内隔离,不会中断整批。 */
  function start(songs: readonly LibraryRow[]): void {
    if (destroyed) return;
    clearFinishTimer();
    runSeq += 1;
    run = initialRunState(songs);
    mode = "running";
    lastBarDone = -1;
    render();
    void runOnce(songs, runSeq);
  }

  async function runOnce(songs: readonly LibraryRow[], seq: number): Promise<void> {
    const downloadOpts: DownloadOptions = {
      dir: opts.dir,
      force: opts.force ?? false,
      lyric: opts.lyric ?? true,
      ...(opts.ffmpeg ? { ffmpeg: opts.ffmpeg } : {}),
      ...(opts.coverUrlFor ? { coverUrlFor: opts.coverUrlFor } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.spawnImpl ? { spawnImpl: opts.spawnImpl } : {}),
      onSongEvent: (event) => {
        if (destroyed || seq !== runSeq || mode !== "running") return;
        run = applySongEvent(run, event);
        renderProgress();
      },
    };
    let results: DownloadResult[];
    try {
      results = await downloadSongs(songs, downloadOpts);
    } catch (err) {
      // downloadSongs 按设计不抛(每曲失败隔离);此处兜底,防未来内核漂移。
      if (destroyed || seq !== runSeq) return;
      const reason = err instanceof Error ? err.message : String(err);
      run = failPending(run, reason);
      onRunComplete(
        run.songs.map((entry) => ({ cid: entry.song.cid, path: "", status: "failed" })),
      );
      return;
    }
    if (destroyed || seq !== runSeq) return;
    // 终态已由事件驱动渲染;内核契约保证每曲都发 done/failed,这里只兜底
    // 防事件缺口导致的展示不落定,然后按结果做模式切换。
    if (!isRunFinished(run)) {
      run = failPending(run, "run ended without terminal event");
    }
    onRunComplete(results);
  }

  function onKey(key: string): void {
    if (!focused || destroyed) return;
    switch (key) {
      case "ESCAPE":
        opts.onExit();
        break;
      case "c":
      case "C":
        if (mode === "running") opts.onExit();
        break;
      case "r":
      case "R":
        if (mode === "idle") {
          const failed = failedSongs(run);
          if (failed.length > 0) start(failed);
        }
        break;
      default:
        break;
    }
  }

  function focus(): void {
    focused = true;
    if (!keyListenerAttached) {
      keyListenerAttached = true;
      term.on("key", onKey);
    }
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    focused = false;
    if (keyListenerAttached) {
      keyListenerAttached = false;
      term.off("key", onKey);
    }
    clearFinishTimer();
    runSeq += 1;
    if (bar !== null) {
      bar.stop();
      bar = null;
    }
  }

  return { render, focus, destroy, start };
}
