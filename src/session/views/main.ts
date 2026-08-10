/**
 * 主屏视图(票 02):全屏布局 = 顶部状态条 + 中部左右分栏 + 底部操作栏。
 *
 * - 状态条(第 1 行):库状态(歌曲/专辑数、上次同步时间)或同步进度,右侧为
 *   视图标题。首次无库显示「尚未同步 · 按 S 同步」;同步进度/结果也画在这一行
 *   (自绘进度条,不阻塞主循环)。
 * - 中部(3..H-3):左 2/3 专辑网格容器(mountGrid 钩子,03 落位)+ 右 1/3
 *   详情面板容器(04 落位)。
 * - 操作栏(H-2):同步 / 搜索 / 批量下载 / 启动网页控制台 / 退出,快捷键
 *   S / F / D / W / Q。
 * - 提示行(H-1):当前上下文快捷键提示。
 *
 * 布局随终端 resize 重排(app.ts 转发 handleResize)。所有输出经 terminal-kit,
 * 文案全部来自 strings.ts。
 *
 * 同步语义(见 startSync):内核 runSync 签名冻结、无中止信号,「取消」= 关闭
 * 进度显示、后台继续收尾,完成/失败后状态条按 store 实际内容刷新;Ctrl-C 任意
 * 时刻立即退出(由 app.ts 处理)。同步期间主循环保持响应(S 忽略、Esc 取消进度、
 * 其余快捷键照常)。
 */
import type { SirenApi, Store, SyncProgress } from "../../types.js";
import { runSync } from "../../sync/sync.js";
import { term } from "../terminal.js";
import { STRINGS } from "../strings.js";

/** 单个字符的终端显示宽度:ASCII/框线/块符为 1,CJK 等宽字符为 2。 */
function charWidth(ch: string): number {
  const c = ch.codePointAt(0) ?? 0;
  return c > 0xff && !(c >= 0x2500 && c <= 0x259f) ? 2 : 1;
}

/** 字符串的终端显示宽度(供对齐/截断/居中计算)。 */
export function textWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += charWidth(ch);
  return width;
}

/** 按显示宽度截断,绝不超宽(可能丢掉一个宽字符,但不会劈开半截)。 */
export function truncateToWidth(text: string, maxWidth: number): string {
  if (textWidth(text) <= maxWidth) return text;
  let out = "";
  let width = 0;
  for (const ch of text) {
    const w = charWidth(ch);
    if (width + w > maxWidth) break;
    out += ch;
    width += w;
  }
  return out;
}

/**
 * 主屏布局(按终端宽高计算,resize 时重算)。
 * 03 的网格渲染区域 = 左栏内区:x ∈ [2, gridRight-1],y ∈ [middleTop+1, middleBottom-1]。
 */
export interface MainLayout {
  width: number;
  height: number;
  statusY: number;
  middleTop: number;
  middleBottom: number;
  /** 左栏(专辑网格)右边界(含边框列)。 */
  gridRight: number;
  /** 右栏(详情面板)左边界(含边框列)。 */
  detailLeft: number;
  actionY: number;
  hintY: number;
}

export function computeMainLayout(width: number, height: number): MainLayout {
  const gridRight = Math.max(1, Math.floor((width * 2) / 3));
  return {
    width,
    height,
    statusY: 1,
    middleTop: 3,
    middleBottom: Math.max(4, height - 3),
    gridRight,
    detailLeft: gridRight + 1,
    actionY: Math.max(4, height - 2),
    hintY: Math.max(4, height - 1),
  };
}

/**
 * 专辑网格组件实例(03 的 createAlbumGrid 返回结构,结构类型即契约)。
 * 挂载后主屏在左栏容器内调用 render();focus() 在挂载/回到主屏时通知网格接管
 * 输入;destroy() 在卸载/退出会话时释放资源。
 */
export interface GridInstance {
  render(): void;
  focus(): void;
  destroy(): void;
}

/** 主屏发往 app 层的路由/退出回调(视图切换保持薄回调)。 */
export interface MainScreenRoutes {
  /** 打开搜索视图(05 落位,当前为占位屏)。 */
  openSearch(): void;
  /** 打开批量下载视图(06 落位,当前为占位屏)。 */
  openBatchDownload(): void;
  /** 打开下载进度面板(06 落位,当前为占位屏)。 */
  openProgressPanel(): void;
  /** 启动网页控制台(07 落位,当前为占位屏)。 */
  openServe(): void;
  /** 用户确认退出后调用(app 层执行 exitSession)。 */
  quit(): void;
}

export interface MainScreenDeps {
  store: Store;
  api: SirenApi;
  /** 主屏当前是否为活动视图(异步回调只在活动时重绘,避免画到子视图上)。 */
  isActive(): boolean;
  routes: MainScreenRoutes;
}

export interface MainScreen {
  /** 全量重绘(进入主屏 / resize)。 */
  render(): void;
  /** 处理主屏按键;未消费的按键忽略。 */
  handleKey(key: string): void;
  /** 终端 resize 后重排重绘。 */
  handleResize(): void;
  /** 挂载/替换/卸载专辑网格组件(03 落位)。 */
  mountGrid(grid: GridInstance | null): void;
  /** 释放资源(退出会话时由 app 层调用)。 */
  destroy(): void;
}

interface SyncState {
  running: boolean;
  /** 进度是否仍显示(用户按 Esc 可关闭显示,后台继续)。 */
  watching: boolean;
  result: "idle" | "ok" | "failed";
  phase: "songs" | "albums" | null;
  fetched: number;
  total: number;
  /** 最近一次失败原因(展示在状态条)。 */
  error: string | null;
}

interface LibraryStats {
  songs: number;
  albums: number;
  /** 会话内最近一次成功同步的完成时间;启动时(库已存在)未知为 null。 */
  syncedAt: Date | null;
}

/** 从 store 读出当前库统计:歌曲数 = 平铺行数,专辑数 = 去重 albumCid。 */
function readLibraryStats(store: Store): LibraryStats {
  const rows = store.library();
  const albums = new Set(
    rows.map((row) => row.albumCid).filter((cid): cid is string => cid !== null),
  ).size;
  return { songs: rows.length, albums, syncedAt: null };
}

export function createMainScreen(deps: MainScreenDeps): MainScreen {
  const { store, api, isActive, routes } = deps;
  let layout = computeMainLayout(term.width, term.height);
  let stats = readLibraryStats(store);
  let sync: SyncState = {
    running: false,
    watching: false,
    result: "idle",
    phase: null,
    fetched: 0,
    total: 0,
    error: null,
  };
  let grid: GridInstance | null = null;
  let confirmQuit = false;
  let destroyed = false;

  /** 状态条左侧文本(纯文本,不含 markup)。 */
  function buildStatusText(): string {
    const summary = STRINGS.statusBar.summary(stats.songs, stats.albums);
    const lastSync =
      stats.syncedAt === null
        ? ""
        : ` · ${STRINGS.statusBar.lastSync(
            stats.syncedAt.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
          )}`;
    if (sync.running) {
      if (!sync.watching) return `${STRINGS.sync.background} · ${summary}`;
      if (sync.phase === null) return STRINGS.sync.starting;
      const phase =
        sync.phase === "songs" ? STRINGS.sync.phaseSongs : STRINGS.sync.phaseAlbums;
      const ratio = sync.total > 0 ? sync.fetched / sync.total : 0;
      const cells = Math.max(0, Math.min(10, Math.round(ratio * 10)));
      return `${STRINGS.sync.progress(phase, sync.fetched, sync.total)} ${"▓".repeat(cells)}${"░".repeat(10 - cells)}`;
    }
    if (sync.result === "failed") {
      const reason = sync.error === null ? "" : `:${sync.error.replace(/\^/g, "^^")}`;
      return `${STRINGS.sync.failed}${reason} · ${summary}`;
    }
    if (sync.result === "ok") {
      return `${STRINGS.sync.done} · ${summary}${lastSync}`;
    }
    if (stats.songs === 0 && stats.albums === 0) {
      return `${STRINGS.statusBar.neverSynced} · ${STRINGS.sync.shortcut}`;
    }
    return `${summary}${lastSync}`;
  }

  /** 全量重绘。 */
  function render(): void {
    if (destroyed) return;
    term.clear();
    renderStatusBar();
    renderMiddle();
    renderActionBar();
    renderHintLine();
  }

  /** 状态条行:确认退出时显示退出确认,否则显示库状态/同步进度 + 视图标题。 */
  function renderStatusBar(): void {
    if (confirmQuit) {
      renderQuitConfirm();
      return;
    }
    const left = buildStatusText();
    const right = STRINGS.app.views.library;
    const rightWidth = textWidth(right);
    const pad = layout.width - textWidth(left) - rightWidth;
    if (pad < 1) {
      // 宽度不足:舍弃右侧标题,仅显示状态文本
      const fit = truncateToWidth(left, layout.width);
      term.moveTo(1, layout.statusY).eraseLine();
      term(`^#^K^+^W${fit}${" ".repeat(Math.max(0, layout.width - textWidth(fit)))}`);
      return;
    }
    term.moveTo(1, layout.statusY).eraseLine();
    term(`^#^K^+^W${left}${" ".repeat(pad)}${right}`);
  }

  /** 退出确认(画在状态条行,黑字白底,醒目)。 */
  function renderQuitConfirm(): void {
    const line = `${STRINGS.confirm.quitTitle}  [Y] ${STRINGS.confirm.quitYes} · [N] ${STRINGS.confirm.quitNo}`;
    const fit = truncateToWidth(line, layout.width);
    term.moveTo(1, layout.statusY).eraseLine();
    term(`^#^W^+^k${fit}${" ".repeat(Math.max(0, layout.width - textWidth(fit)))}`);
  }

  /** 中部:左 2/3 网格容器 + 右 1/3 详情容器(均带边框与标题)。 */
  function renderMiddle(): void {
    drawBox(1, layout.middleTop, layout.gridRight, layout.middleBottom, STRINGS.main.gridTitle);
    drawBox(
      layout.detailLeft,
      layout.middleTop,
      layout.width,
      layout.middleBottom,
      STRINGS.main.detailTitle,
    );
    if (grid !== null) {
      // 03 落位:网格组件在左栏内区自绘(区域见 MainLayout 注释)
      grid.render();
    } else {
      term.moveTo(3, layout.middleTop + 1).dim(STRINGS.main.gridPlaceholder);
    }
    term.moveTo(layout.detailLeft + 2, layout.middleTop + 1).dim(STRINGS.main.detailPlaceholder);
  }

  /** 画一个带标题的矩形边框(坐标含边界)。 */
  function drawBox(x1: number, y1: number, x2: number, y2: number, title: string): void {
    if (x2 <= x1 || y2 <= y1) return;
    const fill = Math.max(0, x2 - x1 - 3 - textWidth(title));
    term.moveTo(x1, y1)(`┌ ${title} ${"─".repeat(fill)}┐`);
    for (let y = y1 + 1; y < y2; y++) {
      term.moveTo(x1, y)("│");
      term.moveTo(x2, y)("│");
    }
    term.moveTo(x1, y2)(`└${"─".repeat(Math.max(0, x2 - x1 - 1))}┘`);
  }

  /** 底部操作栏(灰底高亮,快捷键内联)。 */
  function renderActionBar(): void {
    const items = [
      `[S] ${STRINGS.actionBar.sync}`,
      `[F] ${STRINGS.actionBar.search}`,
      `[D] ${STRINGS.actionBar.batchDownload}`,
      `[W] ${STRINGS.actionBar.serve}`,
      `[Q] ${STRINGS.actionBar.quit}`,
    ];
    const line = items.join("   ");
    const fit = truncateToWidth(line, layout.width);
    term.moveTo(1, layout.actionY).eraseLine();
    term(`^#^K^+^W${fit}${" ".repeat(Math.max(0, layout.width - textWidth(fit)))}`);
  }

  /** 底部提示行(暗色)。 */
  function renderHintLine(): void {
    const hint = sync.running && sync.watching ? STRINGS.sync.hint : STRINGS.actionBar.hint;
    const fit = truncateToWidth(hint, layout.width);
    term.moveTo(1, layout.hintY).eraseLine();
    term(`^K${fit}`);
  }

  /** 主屏按键。退出确认态只认 y/n/Esc;Ctrl-C 由 app.ts 在分发前截走。 */
  function handleKey(key: string): void {
    if (confirmQuit) {
      if (key === "y" || key === "Y") {
        confirmQuit = false;
        routes.quit();
      } else if (key === "n" || key === "N" || key === "ESCAPE") {
        confirmQuit = false;
        renderStatusBar();
      }
      return;
    }
    switch (key) {
      case "ESCAPE":
        if (sync.running) {
          // 取消进度显示:后台同步继续(内核 runSync 不可中止),完成后照常刷新
          sync.watching = false;
          renderStatusBar();
          renderHintLine();
        } else {
          confirmQuit = true;
          renderStatusBar();
        }
        return;
      case "s":
      case "S":
        if (!sync.running) startSync();
        return;
      case "f":
      case "F":
        routes.openSearch();
        return;
      case "d":
      case "D":
        routes.openBatchDownload();
        return;
      case "w":
      case "W":
        routes.openServe();
        return;
      case "q":
      case "Q":
        confirmQuit = true;
        renderStatusBar();
        return;
      default:
        return;
    }
  }

  /** 操作栏「同步」:后台运行,进度画在状态条,不阻塞主循环。 */
  function startSync(): void {
    sync = {
      running: true,
      watching: true,
      result: "idle",
      phase: null,
      fetched: 0,
      total: 0,
      error: null,
    };
    renderStatusBar();
    renderHintLine();
    void runSync(api, store, onSyncProgress)
      .then(onSyncDone)
      .catch((err: unknown) => {
        if (!sync.running) return;
        sync.running = false;
        sync.phase = null;
        sync.result = "failed";
        sync.error = err instanceof Error ? err.message : String(err);
        if (isActive()) {
          renderStatusBar();
          renderHintLine();
        }
      });
  }

  function onSyncProgress(progress: SyncProgress): void {
    if (!sync.running) return;
    sync.phase = progress.phase;
    sync.fetched = progress.fetched;
    sync.total = progress.total;
    if (sync.watching && isActive()) renderStatusBar();
  }

  function onSyncDone(): void {
    if (!sync.running) return;
    sync.running = false;
    sync.phase = null;
    sync.result = "ok";
    stats = readLibraryStats(store);
    stats.syncedAt = new Date();
    if (isActive()) {
      renderStatusBar();
      renderHintLine();
    }
  }

  function handleResize(): void {
    layout = computeMainLayout(term.width, term.height);
    render();
  }

  /** 挂载/替换/卸载专辑网格组件(03 落位,见 GridInstance)。 */
  function mountGrid(next: GridInstance | null): void {
    if (grid === next) return;
    grid?.destroy();
    grid = next;
    if (grid !== null) grid.focus();
    render();
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    grid?.destroy();
    grid = null;
  }

  return { render, handleKey, handleResize, mountGrid, destroy };
}
