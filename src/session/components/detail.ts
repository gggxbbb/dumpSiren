/**
 * 详情面板组件(票 04):封面大图 + 专辑信息 + 曲目多选列表 + 下载按钮。
 *
 * - 数据:store.getAlbum(cid) 取封面/简介,store.library(albumCid) 取有序
 *   曲目行(按 trackNumber 排序,见 db.ts);封面经缓存目录下载后由
 *   ScreenBufferHD.loadImage 解码(same as grid.ts)。
 * - 多选状态机 / 下载状态标注 / 选中→下载列表构建全部在 detail.logic.ts
 *   (纯逻辑),本文件只做渲染与输入。
 * - screen 合成模式同 grid:提供时只 blit 进主屏缓冲,由主屏统一 flush;
 *   缺省直绘终端。挂载位置(x/y/width/height)由调用方(07 接线)按
 *   computeMainLayout 的右栏内区传入。
 * - keys:UP/DOWN 移动、SPACE 切换多选、A/N 全选/全不选、ENTER 触发
 *   onDownload(选中曲目)、ESCAPE → onExit;CTRL_C 不消费,交给应用。
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import terminalKit from "terminal-kit";
import type { ScreenBuffer, ScreenBufferHD, Terminal } from "terminal-kit";
import type { LibraryRow, Store } from "../../types.js";
import { STRINGS } from "../strings.js";
import { onExitCleanup } from "../terminal.js";
import { displayWidthOfStr, truncateByDisplayWidth } from "./grid.logic.js";
import {
  buildDownloadList,
  buildTrackItems,
  emptyStatusOverrides,
  initialDetailSelection,
  isTrackSelected,
  scrollOffsetFor,
  selectAllTracks,
  selectNoTracks,
  selectedCount,
  toggleTrackSelection,
  type DetailSelectionState,
  type DetailTrackItem,
  type DownloadStatusOverrides,
  type TrackDownloadStatus,
} from "./detail.logic.js";

/**
 * Promise.withResolvers 是运行时 API(Node ≥ 20.12 原生),tsconfig 的
 * lib 还是 ES2022,这里补上类型声明即可,不产生任何运行时代码。
 */
declare global {
  interface PromiseConstructor {
    withResolvers<T>(): {
      promise: Promise<T>;
      resolve: (value: T | PromiseLike<T>) => void;
      reject: (reason?: unknown) => void;
    };
  }
}

export interface DetailPanelOptions {
  term: Terminal;
  /** 可选:合成到的主屏缓冲。提供时面板只 blit 进该缓冲,由主屏统一 flush;
   * 缺省时面板自己 draw 到终端。 */
  screen?: ScreenBufferHD;
  store: Store;
  /** 当前专辑(grid 选中项;grid.logic 的 AlbumGridItem 形态)。 */
  album: { cid: string; name: string; artists: readonly string[]; coverUrl: string | null };
  /** 下载目标目录(已下载判定 + 下载写入);缺省与 CLI 一致 "./siren-library"。 */
  downloadDir?: string;
  /** 文件存在判定(测试/冒烟注入);缺省 node:fs existsSync。 */
  exists?: (path: string) => boolean;
  /** 下载状态覆盖(下载中/失败);06 由 onSongEvent 经 updateStatus 注入。 */
  statusOverrides?: DownloadStatusOverrides;
  /** 下载选中曲目(06 落地的进度面板由调用方接走)。 */
  onDownload: (songs: LibraryRow[]) => void;
  onExit: () => void;
  /** 面板在合成目标里的偏移(合成模式用)。 */
  x?: number;
  y?: number;
  /** 面板视口尺寸;缺省取 term 当前尺寸。 */
  width?: number;
  height?: number;
  /** 封面缓存目录;缺省 os.tmpdir()/dumpsiren-covers(与 grid 一致)。 */
  coverCacheDir?: string;
}

export interface DetailPanel {
  /** 按当前视口重排并输出。resize 后调用方需重新调用。 */
  render(): void;
  /** 开始接收键盘输入。 */
  focus(): void;
  /** 停止输入并释放缓冲与封面缓存;幂等;注册了退出清理。 */
  destroy(): void;
  /** 当前选中曲目(按曲目列表顺序);空选中为空数组。 */
  selectedSongs(): LibraryRow[];
  /** 06 接线:替换下载状态覆盖(下载中/失败)并重绘状态标注。 */
  updateStatus(overrides: DownloadStatusOverrides): void;
}

/** 颜色(16 进制,ScreenBufferHD 支持)。 */
const C = {
  panelBg: "#10131c",
  rowBg: "#161a24",
  rowSelBg: "#2a3350",
  name: "#d6dce8",
  artist: "#8f99ab",
  intro: "#7a8496",
  border: "#60687a",
  placeholder: "#7a8496",
  track: "#c6cdd9",
  trackSelMarker: "#ffc040",
  statusNone: "#5a6374",
  statusDownloaded: "#4cc38a",
  statusDownloading: "#e8c95c",
  statusFailed: "#e06c5c",
  button: "#262114",
  buttonSelBg: "#ffc040",
  buttonText: "#d6dce8",
  buttonTextSel: "#181612",
} as const;

/** 面板内布局(视口格子坐标)。 */
interface PanelLayout {
  /** 内容区宽(两侧各留 1 列)。 */
  innerW: number;
  coverX: number;
  coverY: number;
  coverW: number;
  coverH: number;
  /** 专辑名 / 艺术家 / 简介首行。 */
  nameY: number;
  artistY: number;
  introY: number;
  /** 简介行数(截断)。 */
  introLines: number;
  /** 曲目列表可视区(半开区间 [trackTop, trackBottom))。 */
  trackTop: number;
  trackBottom: number;
  capacity: number;
  /** 底部按钮行 / 提示行。 */
  buttonY: number;
  hintY: number;
}

function computeLayout(width: number, height: number): PanelLayout {
  const innerW = Math.max(4, width - 2);
  const buttonY = Math.max(2, height - 2);
  const hintY = height - 1;
  const introLines = 2;
  const coverW = innerW;
  // 封面高度受「按钮行之上可用空间」约束,小终端不挤压底部按钮
  const coverH = Math.min(coverW, Math.max(2, Math.floor((buttonY - 1) / 3)));
  const nameY = coverH + 1;
  const artistY = nameY + 1;
  const introY = artistY + 1;
  const trackTop = Math.min(introY + introLines + 1, buttonY);
  const capacity = Math.max(0, buttonY - trackTop);
  return {
    innerW,
    coverX: 1,
    coverY: 0,
    coverW,
    coverH,
    nameY,
    artistY,
    introY,
    introLines,
    trackTop,
    trackBottom: buttonY,
    capacity,
    buttonY,
    hintY,
  };
}

export function createDetailPanel(opts: DetailPanelOptions): DetailPanel {
  const { term, store, album, onDownload, onExit } = opts;
  const composite = opts.screen !== undefined;
  const dir = opts.downloadDir ?? "./siren-library";
  const exists = opts.exists ?? existsSync;
  const cacheDir = opts.coverCacheDir ?? join(tmpdir(), "dumpsiren-covers");

  const coverFileCache = new Map<string, Promise<string | null>>();
  let coverBuffer: ScreenBufferHD | null = null;
  let coverInflight = false;
  /** 是否已尝试加载封面(成功/失败都置位,避免每次 render 重复下载)。 */
  let coverAttempted = false;

  let tracks: LibraryRow[] = [];
  let selection: DetailSelectionState = initialDetailSelection();
  let overrides: DownloadStatusOverrides = opts.statusOverrides ?? emptyStatusOverrides();
  let selectionIndex = 0;
  let scroll = 0;

  let focused = false;
  let destroyed = false;
  let keyListenerAttached = false;
  let layout: PanelLayout;
  let viewport: { width: number; height: number };
  let screen: ScreenBufferHD | undefined;

  /** 从 Store 读曲目行(每次 render 重读,下载完成后状态可刷新)。 */
  function readTracks(): LibraryRow[] {
    return album.cid === "" ? [] : store.library(album.cid);
  }

  function measure(): void {
    const width = Math.max(1, Math.floor(opts.width ?? term.width));
    const height = Math.max(4, Math.floor(opts.height ?? term.height));
    viewport = { width, height };
    layout = computeLayout(width, height);
  }

  function ensureScreen(): void {
    if (
      screen !== undefined &&
      screen.width === viewport.width &&
      screen.height === viewport.height
    ) {
      return;
    }
    destroyScreenBuffer(screen);
    screen = new terminalKit.ScreenBufferHD({
      width: viewport.width,
      height: viewport.height,
      dst: composite ? (opts.screen as ScreenBufferHD) : term,
      blending: true,
    });
  }

  function attrOf(color: string, bgColor?: string, style?: { bold?: boolean }): ScreenBuffer.Attributes {
    return { color, bgColor, ...style } as ScreenBuffer.Attributes;
  }

  function fillRect(
    x: number,
    y: number,
    w: number,
    h: number,
    attr: ScreenBuffer.Attributes,
    char = " ",
  ): void {
    if (w <= 0 || h <= 0 || screen === undefined) return;
    for (let row = y; row < y + h; row++) {
      screen.put({ x, y: row, attr, wrap: true, dx: 0, dy: 0 }, char.repeat(w));
    }
  }

  function clearScreen(): void {
    if (screen === undefined) return;
    // 面板自持不透明底色(合成/直绘一致;ScreenBufferHD.object2attr 会把
    // 缺省 bgColor 解析为不透明黑,故所有 put 都显式带背景色)。
    fillRect(0, 0, viewport.width, viewport.height, attrOf(C.panelBg, C.panelBg));
  }

  function destroyScreenBuffer(buf: ScreenBufferHD | null | undefined): void {
    (buf as unknown as { destroy?: () => void } | null | undefined)?.destroy?.();
  }

  function flush(): void {
    if (screen === undefined) return;
    if (composite && opts.screen !== undefined) {
      screen.draw({ dst: opts.screen, x: opts.x ?? 0, y: opts.y ?? 0, blending: true });
    } else {
      screen.draw({ delta: true });
    }
  }

  // ---------- 封面 ----------

  function coverUrlFor(): string | null {
    const url = store.getAlbum(album.cid)?.coverUrl ?? album.coverUrl;
    return url === "" ? null : url;
  }

  function coverExtensionOf(url: string): string {
    try {
      return extname(new URL(url).pathname) || ".jpg";
    } catch {
      return ".jpg";
    }
  }

  /** 下载封面到缓存目录(URL 哈希文件名),已存在则直接复用。失败返回 null。 */
  function coverFileFor(url: string): Promise<string | null> {
    let pending = coverFileCache.get(url);
    if (pending === undefined) {
      pending = downloadCover(url).catch(() => null);
      coverFileCache.set(url, pending);
    }
    return pending;
  }

  async function downloadCover(url: string): Promise<string | null> {
    const file = join(
      cacheDir,
      `${createHash("sha1").update(url).digest("hex")}${coverExtensionOf(url)}`,
    );
    if (existsSync(file)) return file;
    let response: Response;
    try {
      response = await fetch(url);
    } catch {
      return null;
    }
    if (!response.ok || response.body === null) return null;
    try {
      mkdirSync(cacheDir, { recursive: true });
      const part = `${file}.part`;
      await pipeline(
        Readable.fromWeb(response.body as unknown as WebReadableStream),
        createWriteStream(part),
      );
      renameSync(part, file);
      return file;
    } catch {
      return null;
    }
  }

  function decodeCover(file: string): Promise<ScreenBufferHD | null> {
    const { promise, resolve } = Promise.withResolvers<ScreenBufferHD | null>();
    terminalKit.ScreenBufferHD.loadImage(
      file,
      // 半块渲染:纵向每 2 像素 → 1 个终端格,故高 ×2;保持宽高比
      { shrink: { width: layout.coverW, height: layout.coverH * 2 } },
      (err, image) => {
        if (err !== null && err !== undefined) resolve(null);
        else resolve(image ?? null);
      },
    );
    return promise;
  }

  async function loadCoverBuffer(): Promise<void> {
    const url = coverUrlFor();
    if (url === null) return;
    const file = await coverFileFor(url);
    if (file === null) return;
    const buf = await decodeCover(file);
    if (destroyed || buf === null) return;
    destroyScreenBuffer(coverBuffer);
    coverBuffer = buf;
    renderCover();
    flush();
  }

  function renderCover(): void {
    if (screen === undefined) return;
    if (coverBuffer !== null) {
      const bx = layout.coverX + Math.max(0, Math.floor((layout.coverW - coverBuffer.width) / 2));
      const by = layout.coverY + Math.max(0, Math.floor((layout.coverH - coverBuffer.height) / 2));
      coverBuffer.draw({ dst: screen, x: bx, y: by, blending: true });
      return;
    }
    // 缺图占位:带边框的空盒 + 居中提示
    const borderAttr = attrOf(C.border, C.panelBg);
    const leftX = layout.coverX;
    const rightX = layout.coverX + layout.coverW - 1;
    const bottomY = layout.coverY + layout.coverH - 1;
    screen.put(
      { x: leftX, y: layout.coverY, attr: borderAttr, wrap: true, dx: 0, dy: 0 },
      `┌${"─".repeat(Math.max(0, layout.coverW - 2))}┐`,
    );
    screen.put(
      { x: leftX, y: bottomY, attr: borderAttr, wrap: true, dx: 0, dy: 0 },
      `└${"─".repeat(Math.max(0, layout.coverW - 2))}┘`,
    );
    for (let ry = layout.coverY + 1; ry < bottomY; ry++) {
      screen.put({ x: leftX, y: ry, attr: borderAttr, wrap: true, dx: 0, dy: 0 }, "│");
      screen.put({ x: rightX, y: ry, attr: borderAttr, wrap: true, dx: 0, dy: 0 }, "│");
    }
    const label = `♪ ${STRINGS.detail.noCover}`;
    const lx = layout.coverX + Math.max(0, Math.floor((layout.coverW - displayWidthOfStr(label)) / 2));
    screen.put(
      { x: lx, y: layout.coverY + Math.floor(layout.coverH / 2), attr: attrOf(C.placeholder, C.panelBg), wrap: true, dx: 0, dy: 0 },
      label,
    );
  }

  function ensureCover(): void {
    if (coverAttempted || coverInflight || coverUrlFor() === null) return;
    coverAttempted = true;
    coverInflight = true;
    void loadCoverBuffer().finally(() => {
      coverInflight = false;
    });
  }

  // ---------- 专辑信息 ----------

  function renderHeader(): void {
    if (screen === undefined) return;
    const nameW = layout.innerW;
    const name = truncateByDisplayWidth(album.name, nameW);
    screen.put(
      { x: 1, y: layout.nameY, attr: attrOf(C.name, C.panelBg, { bold: true }), wrap: true, dx: 0, dy: 0 },
      name,
    );
    const artists = album.artists.join(" / ");
    screen.put(
      { x: 1, y: layout.artistY, attr: attrOf(C.artist, C.panelBg), wrap: true, dx: 0, dy: 0 },
      truncateByDisplayWidth(artists, nameW),
    );
    const intro = store.getAlbum(album.cid)?.intro ?? "";
    if (intro !== "") {
      const introW = nameW;
      // 逐行按显示宽度截断,余下文本续到下一行
      let rest = intro;
      for (let i = 0; i < layout.introLines && rest.length > 0; i++) {
        const line = truncateByDisplayWidth(rest, introW);
        if (line === "") break;
        screen.put(
          { x: 1, y: layout.introY + i, attr: attrOf(C.intro, C.panelBg), wrap: true, dx: 0, dy: 0 },
          line,
        );
        rest = rest.slice(line.length);
      }
    }
  }

  // ---------- 曲目列表 ----------

  function statusLabel(status: TrackDownloadStatus): string | null {
    switch (status) {
      case "downloaded":
        return STRINGS.detail.statusDownloaded;
      case "downloading":
        return STRINGS.detail.statusDownloading;
      case "failed":
        return STRINGS.detail.statusFailed;
      case "none":
        return null;
    }
  }

  function statusColor(status: TrackDownloadStatus): string {
    switch (status) {
      case "downloaded":
        return C.statusDownloaded;
      case "downloading":
        return C.statusDownloading;
      case "failed":
        return C.statusFailed;
      case "none":
        return C.statusNone;
    }
  }

  /** 曲目行内容:标记 + 曲目号 + 歌名(+ 艺术家),右端状态标注。 */
  function renderTrackRow(item: DetailTrackItem, track: LibraryRow, rowY: number): void {
    if (screen === undefined || rowY < layout.trackTop || rowY >= layout.trackBottom) return;
    const selected = isTrackSelected(selection, item.cid);
    const rowBg = selected ? C.rowSelBg : C.rowBg;
    fillRect(1, rowY, layout.innerW, 1, attrOf(C.track, rowBg));
    const marker = selected ? "[x]" : "[ ]";
    screen.put(
      { x: 1, y: rowY, attr: attrOf(selected ? C.trackSelMarker : C.statusNone, rowBg), wrap: true, dx: 0, dy: 0 },
      marker,
    );
    const trackNo = String(track.trackNumber ?? 0).padStart(2, "0");
    const label = statusLabel(item.status);
    const statusW = label === null ? 0 : displayWidthOfStr(label) + 1;
    // 标记后可用宽:innerW - 标记(3) - 间隔(1) - 状态标注
    const contentW = Math.max(1, layout.innerW - 4 - statusW);
    // 艺术家预算:约 1/3,歌名占其余
    const artistBudget = Math.min(12, Math.floor(contentW / 3));
    const nameW = Math.max(1, contentW - 3 - artistBudget);
    const name = truncateByDisplayWidth(item.name, nameW);
    const head = `${trackNo} ${name}`;
    screen.put({ x: 5, y: rowY, attr: attrOf(C.track, rowBg), wrap: true, dx: 0, dy: 0 }, head);
    const artistText = item.artists.join("/");
    const artistW = contentW - 3 - displayWidthOfStr(name);
    if (artistW > 0 && artistText !== "") {
      const art = truncateByDisplayWidth(artistText, artistW);
      screen.put(
        { x: 5 + displayWidthOfStr(head) + 1, y: rowY, attr: attrOf(C.artist, rowBg), wrap: true, dx: 0, dy: 0 },
        art,
      );
    }
    if (label !== null) {
      const sx = layout.innerW - statusW + 1;
      screen.put(
        { x: sx, y: rowY, attr: attrOf(statusColor(item.status), rowBg), wrap: true, dx: 0, dy: 0 },
        label,
      );
    }
  }

  function renderTracks(): void {
    if (screen === undefined) return;
    // 先清空曲目区(面板底色)
    fillRect(1, layout.trackTop, layout.innerW, layout.capacity, attrOf(C.panelBg, C.panelBg));
    const items = buildTrackItems(tracks, dir, exists, overrides);
    if (items.length === 0) {
      screen.put(
        { x: 1, y: layout.trackTop, attr: attrOf(C.intro, C.panelBg), wrap: true, dx: 0, dy: 0 },
        STRINGS.detail.noTracks,
      );
      return;
    }
    for (let i = scroll; i < Math.min(scroll + layout.capacity, items.length); i++) {
      const item = items[i];
      const track = tracks[i];
      if (item === undefined || track === undefined) continue;
      renderTrackRow(item, track, layout.trackTop + (i - scroll));
    }
  }

  // ---------- 底部 ----------

  function renderFooter(): void {
    if (screen === undefined) return;
    const count = selectedCount(selection);
    const button = ` ${STRINGS.detail.downloadSelected(count)} `;
    const active = count > 0;
    const bAttr = active
      ? attrOf(C.buttonTextSel, C.buttonSelBg, { bold: true })
      : attrOf(C.buttonText, C.button);
    fillRect(1, layout.buttonY, layout.innerW, 1, attrOf(C.button, C.button));
    screen.put({ x: 1, y: layout.buttonY, attr: bAttr, wrap: true, dx: 0, dy: 0 }, button);
    const extras = `${STRINGS.download.selectAll}[A] · ${STRINGS.download.selectNone}[N]`;
    const exW = layout.innerW - displayWidthOfStr(button);
    if (exW > 0) {
      const ex = truncateByDisplayWidth(extras, exW);
      screen.put(
        { x: 1 + displayWidthOfStr(button), y: layout.buttonY, attr: attrOf(C.statusNone, C.button), wrap: true, dx: 0, dy: 0 },
        ex,
      );
    }
    screen.put(
      { x: 1, y: layout.hintY, attr: attrOf(C.intro, C.panelBg), wrap: true, dx: 0, dy: 0 },
      truncateByDisplayWidth(STRINGS.detail.hint, layout.innerW),
    );
  }

  // ---------- 渲染入口 ----------

  function render(): void {
    measure();
    ensureScreen();
    tracks = readTracks();
    clampSelection();
    clearScreen();
    renderCover();
    renderHeader();
    renderTracks();
    renderFooter();
    ensureCover();
    flush();
  }

  function clampSelection(): void {
    if (tracks.length === 0) {
      selectionIndex = -1;
      scroll = 0;
      return;
    }
    selectionIndex = Math.min(Math.max(selectionIndex, 0), tracks.length - 1);
    scroll = scrollOffsetFor(selectionIndex, scroll, layout.capacity);
  }

  /** 只重绘曲目列表与底部(选中/状态变化时)。 */
  function redrawListAndFooter(): void {
    if (screen === undefined) return;
    renderTracks();
    renderFooter();
    flush();
  }

  // ---------- 输入 ----------

  function move(delta: number): void {
    if (tracks.length === 0) return;
    const next = Math.min(Math.max(selectionIndex + delta, 0), tracks.length - 1);
    if (next === selectionIndex) return;
    selectionIndex = next;
    const nextScroll = scrollOffsetFor(selectionIndex, scroll, layout.capacity);
    if (nextScroll !== scroll) {
      scroll = nextScroll;
      renderTracks();
      renderFooter();
      flush();
      return;
    }
    const items = buildTrackItems(tracks, dir, exists, overrides);
    const prevItem = items[selectionIndex - delta];
    const nextItem = items[selectionIndex];
    if (prevItem !== undefined) {
      const prevTrack = tracks[selectionIndex - delta];
      if (prevTrack !== undefined) {
        renderTrackRow(prevItem, prevTrack, layout.trackTop + (selectionIndex - delta - scroll));
      }
    }
    if (nextItem !== undefined) {
      const nextTrack = tracks[selectionIndex];
      if (nextTrack !== undefined) {
        renderTrackRow(nextItem, nextTrack, layout.trackTop + (selectionIndex - scroll));
      }
    }
    flush();
  }

  function toggleSelection(): void {
    if (tracks.length === 0) return;
    const track = tracks[selectionIndex];
    if (track === undefined) return;
    selection = toggleTrackSelection(selection, track.cid);
    redrawListAndFooter();
  }

  function selectAll(): void {
    selection = selectAllTracks(selection, tracks);
    redrawListAndFooter();
  }

  function selectNone(): void {
    selection = selectNoTracks();
    redrawListAndFooter();
  }

  function confirmDownload(): void {
    const songs = buildDownloadList(selection, tracks);
    if (songs.length === 0) return;
    onDownload(songs);
  }

  function onKey(key: string): void {
    if (!focused || destroyed) return;
    switch (key) {
      case "UP":
        move(-1);
        break;
      case "DOWN":
        move(1);
        break;
      case "SPACE":
        toggleSelection();
        break;
      case "a":
      case "A":
        selectAll();
        break;
      case "n":
      case "N":
        selectNone();
        break;
      case "ENTER":
      case "KP_ENTER":
        confirmDownload();
        break;
      case "ESCAPE":
        onExit();
        break;
      default:
        // 未消费按键(含 CTRL_C)原样放行给应用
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
    destroyScreenBuffer(screen);
    screen = undefined;
    destroyScreenBuffer(coverBuffer);
    coverBuffer = null;
    coverFileCache.clear();
  }

  function selectedSongs(): LibraryRow[] {
    return buildDownloadList(selection, tracks);
  }

  function updateStatus(next: DownloadStatusOverrides): void {
    if (destroyed) return;
    overrides = next;
    redrawListAndFooter();
  }

  // 应用退出(显式 exitSession / SIGINT / exit)时释放组件
  onExitCleanup(() => destroy());

  return { render, focus, destroy, selectedSongs, updateStatus };
}
