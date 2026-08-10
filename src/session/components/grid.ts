/**
 * 专辑网格组件:ScreenBufferHD 自绘 + 封面缩略图 + 分页 + 选中态。
 *
 * 几何/分页/选中迁移全部在 grid.logic.ts(纯逻辑),本文件只做:
 * - 数据:从 Store 派生专辑索引,封面 URL 惰性解析(store.getAlbum)、
 *   封面文件按 URL 哈希缓存到临时目录后由 ScreenBufferHD.loadImage 解码;
 * - 渲染:一块视口大小的 ScreenBufferHD,`draw({ delta: true })` 只输出
 *   变化格;选中移动只重绘新旧两格;
 * - 输入:focus() 后监听 key,方向键/翻页/回车空格/Esc;
 *   CTRL_C 不消费,交给应用退出。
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
import type { Store } from "../../types.js";
import { STRINGS } from "../strings.js";
import { onExitCleanup } from "../terminal.js";
import {
  DEFAULT_CELL_METRICS,
  buildPage,
  computeLayout,
  displayWidthOfStr,
  initialGridState,
  moveSelection,
  type AlbumGridItem,
  type GridCell,
  type GridCellMetrics,
  type GridLayout,
  type GridPage,
  type GridState,
  type GridViewport,
} from "./grid.logic.js";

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

export interface AlbumGridOptions {
  term: Terminal;
  /** 可选:合成到的主屏缓冲。提供时网格只 blit 进该缓冲,由主屏统一 flush;
   * 缺省时网格自己 draw 到终端。 */
  screen?: ScreenBufferHD;
  store: Store;
  onSelect: (album: AlbumGridItem) => void;
  onExit: () => void;
  /** 网格在合成目标里的偏移(合成模式用)。 */
  x?: number;
  y?: number;
  /** 网格视口尺寸;缺省取 term 当前尺寸。 */
  width?: number;
  height?: number;
  /** 格子度量(测试/调参)。 */
  metrics?: GridCellMetrics;
  /** 封面缓存目录;缺省 os.tmpdir()/dumpsiren-covers。 */
  coverCacheDir?: string;
}

export interface AlbumGrid {
  /** 按当前视口重排整页并输出。resize 后调用方需重新调用。 */
  render(): void;
  /** 开始接收键盘输入。 */
  focus(): void;
  /** 停止输入并释放缓冲与封面缓存。幂等;注册了退出清理。 */
  destroy(): void;
  /** 当前选中专辑;空列表为 null。 */
  selected(): AlbumGridItem | null;
}

/** 颜色(16 进制,ScreenBufferHD 支持)。 */
const C = {
  bg: "#0e1018",
  cell: "#161a24",
  cellSel: "#262114",
  box: "#1e2433",
  boxSel: "#332c16",
  border: "#60687a",
  borderSel: "#ffc040",
  name: "#d6dce8",
  nameSel: "#181612",
  nameSelBg: "#ffc040",
  placeholder: "#7a8496",
  pager: "#969eae",
} as const;

/**
 * ScreenBufferHD 的透明属性:@types 只允许 color 为 number|string,
 * 实际 HD 格式接受 {r,g,b,a} 对象 + 透明度标志(见 lib/ScreenBufferHD.js
 * object2attr / blitterCellBlendingIterator)。
 */
function transparentAttr(): ScreenBuffer.Attributes {
  return {
    color: { r: 0, g: 0, b: 0, a: 0 },
    bgColor: { r: 0, g: 0, b: 0, a: 0 },
    styleTransparency: true,
    charTransparency: true,
  } as unknown as ScreenBuffer.Attributes;
}

function destroyScreenBuffer(buf: ScreenBufferHD | null | undefined): void {
  (buf as unknown as { destroy?: () => void } | null | undefined)?.destroy?.();
}

export function createAlbumGrid(opts: AlbumGridOptions): AlbumGrid {
  const { term, store, onSelect, onExit } = opts;
  const metrics = opts.metrics ?? DEFAULT_CELL_METRICS;
  const composite = opts.screen !== undefined;
  const cacheDir = opts.coverCacheDir ?? join(tmpdir(), "dumpsiren-covers");

  const items = buildAlbumItems(store);
  const coverUrlCache = new Map<string, string | null>();
  const coverFileCache = new Map<string, Promise<string | null>>();
  /** cid → 解码后的封面缓冲;null = 缺图/加载失败。 */
  const coverState = new Map<string, ScreenBufferHD | null>();
  const coverInflight = new Set<string>();

  let state: GridState = initialGridState();
  let focused = false;
  let destroyed = false;
  let keyListenerAttached = false;
  let layout: GridLayout;
  let viewport: GridViewport;
  let hintY = 0;
  let screen: ScreenBufferHD | undefined;

  /** 从 Store 派生专辑索引:library() 一次展开,按专辑首次出现顺序去重。 */
  function buildAlbumItems(store: Store): AlbumGridItem[] {
    const byCid = new Map<string, AlbumGridItem>();
    for (const row of store.library()) {
      if (row.albumCid === null || byCid.has(row.albumCid)) continue;
      byCid.set(row.albumCid, {
        cid: row.albumCid,
        name: row.albumName ?? row.albumCid,
        artists: row.artists,
        coverUrl: null,
      });
    }
    return [...byCid.values()];
  }

  function measure(): void {
    const width = Math.max(1, Math.floor(opts.width ?? term.width));
    const height = Math.max(2, Math.floor(opts.height ?? term.height));
    viewport = { width, height };
    // 末行留给分页/空态提示
    layout = computeLayout({ width, height: height - 1 }, metrics);
    hintY = height - 1;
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
    const bg = composite ? transparentAttr() : attrOf(C.bg, C.bg);
    fillRect(0, 0, viewport.width, viewport.height, bg);
  }

  function drawBoxBorder(x: number, y: number, coverW: number, coverH: number, sel: boolean): void {
    const borderAttr = attrOf(
      sel ? C.borderSel : C.border,
      sel ? C.cellSel : C.cell,
      sel ? { bold: true } : undefined,
    );
    const leftX = x;
    const rightX = x + 1 + coverW;
    const bottomY = y + 1 + coverH;
    screen?.put({ x: leftX, y, attr: borderAttr, wrap: true, dx: 0, dy: 0 }, `┌${"─".repeat(coverW)}┐`);
    screen?.put(
      { x: leftX, y: bottomY, attr: borderAttr, wrap: true, dx: 0, dy: 0 },
      `└${"─".repeat(coverW)}┘`,
    );
    for (let ry = y + 1; ry < bottomY; ry++) {
      screen?.put({ x: leftX, y: ry, attr: borderAttr, wrap: true, dx: 0, dy: 0 }, "│");
      screen?.put({ x: rightX, y: ry, attr: borderAttr, wrap: true, dx: 0, dy: 0 }, "│");
    }
  }

  function nameYFor(cellY: number): number {
    return cellY + layout.cellHeight - 1;
  }

  function renderCell(cell: GridCell): void {
    if (screen === undefined) return;
    const sel = cell.selected;
    const coverX = cell.x + metrics.border;
    const coverY = cell.y + metrics.border;
    const coverW = metrics.coverWidth;
    const coverH = metrics.coverHeight;

    fillRect(cell.x, cell.y, layout.cellWidth, layout.cellHeight, attrOf(sel ? C.cellSel : C.cell));
    fillRect(coverX, coverY, coverW, coverH, attrOf(sel ? C.boxSel : C.box));

    const buf = coverState.get(cell.item.cid);
    if (buf !== undefined && buf !== null) {
      const bx = coverX + Math.max(0, Math.floor((coverW - buf.width) / 2));
      const by = coverY + Math.max(0, Math.floor((coverH - buf.height) / 2));
      buf.draw({ dst: screen, x: bx, y: by, blending: true });
    } else {
      const px = coverX + Math.max(0, Math.floor((coverW - 1) / 2));
      const py = coverY + Math.floor(coverH / 2);
      screen.put(
        { x: px, y: py, attr: attrOf(C.placeholder), wrap: true, dx: 0, dy: 0 },
        "♪",
      );
    }

    drawBoxBorder(cell.x, cell.y, coverW, coverH, sel);

    const nameAttr = sel ? attrOf(C.nameSel, C.nameSelBg) : attrOf(C.name);
    const nameW = displayWidthOfStr(cell.name);
    const pad = Math.max(0, layout.cellWidth - nameW - 2);
    const line = ` ${cell.name}${" ".repeat(pad)} `;
    screen.put({ x: cell.x, y: nameYFor(cell.y), attr: nameAttr, wrap: true, dx: 0, dy: 0 }, line);
  }

  function renderHint(page: GridPage): void {
    if (screen === undefined) return;
    const hintAttr = attrOf(C.pager);
    fillRect(0, hintY, viewport.width, 1, hintAttr);
    if (items.length === 0) {
      screen.put(
        { x: 1, y: hintY, attr: hintAttr, wrap: true, dx: 0, dy: 0 },
        STRINGS.grid.emptyLibrary,
      );
      return;
    }
    const left = STRINGS.grid.pageIndicator(page.page + 1, page.pageCount);
    screen.put({ x: 1, y: hintY, attr: hintAttr, wrap: true, dx: 0, dy: 0 }, left);
    const hint = STRINGS.grid.hint;
    const hx = Math.max(2, viewport.width - displayWidthOfStr(hint) - 1);
    screen.put({ x: hx, y: hintY, attr: hintAttr, wrap: true, dx: 0, dy: 0 }, hint);
  }

  function flush(): void {
    if (screen === undefined) return;
    if (composite && opts.screen !== undefined) {
      screen.draw({ dst: opts.screen, x: opts.x ?? 0, y: opts.y ?? 0, blending: true });
    } else {
      screen.draw({ delta: true });
    }
  }

  function renderPage(): void {
    clearScreen();
    const page = buildPage(items, layout, state.page, state.selectedIndex);
    for (const cell of page.cells) {
      renderCell(cell);
      ensureCover(cell);
    }
    renderHint(page);
    flush();
  }

  function redrawCellIfVisible(cell: GridCell): void {
    if (screen === undefined) return;
    const page = buildPage(items, layout, state.page, state.selectedIndex);
    const cur = page.cells.find((c) => c.index === cell.index);
    if (cur !== undefined) {
      renderCell(cur);
      flush();
    }
  }

  function coverUrlFor(item: AlbumGridItem): string | null {
    const cached = coverUrlCache.get(item.cid);
    if (cached !== undefined) return cached;
    const url = store.getAlbum(item.cid)?.coverUrl ?? null;
    coverUrlCache.set(item.cid, url);
    return url;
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
      // 半块渲染:纵向每 2 像素 → 1 个终端格,故高 ×2
      { shrink: { width: metrics.coverWidth, height: metrics.coverHeight * 2 } },
      (err, image) => {
        if (err !== null && err !== undefined) resolve(null);
        else resolve(image ?? null);
      },
    );
    return promise;
  }

  async function loadCoverBuffer(item: AlbumGridItem): Promise<ScreenBufferHD | null> {
    const url = coverUrlFor(item);
    if (url === null) return null;
    const file = await coverFileFor(url);
    if (file === null) return null;
    return decodeCover(file);
  }

  function ensureCover(cell: GridCell): void {
    const cid = cell.item.cid;
    if (coverState.has(cid) || coverInflight.has(cid)) return;
    coverInflight.add(cid);
    void loadCoverBuffer(cell.item).then((buf) => {
      coverState.set(cid, buf);
      coverInflight.delete(cid);
      if (destroyed) return;
      redrawCellIfVisible(cell);
    });
  }

  function selected(): AlbumGridItem | null {
    if (items.length === 0) return null;
    const index = Math.min(Math.max(state.selectedIndex, 0), items.length - 1);
    return items[index] ?? null;
  }

  function clampState(s: GridState): GridState {
    if (items.length === 0) return { page: 0, selectedIndex: -1 };
    const pageCount = Math.max(1, Math.ceil(items.length / layout.pageSize));
    const page = Math.min(Math.max(s.page, 0), pageCount - 1);
    const pageStart = page * layout.pageSize;
    const pageEnd = Math.min(pageStart + layout.pageSize, items.length);
    const selectedIndex = Math.min(Math.max(s.selectedIndex, pageStart), Math.max(pageStart, pageEnd - 1));
    return { page, selectedIndex };
  }

  function move(dir: "up" | "down" | "left" | "right" | "pageUp" | "pageDown"): void {
    const next = moveSelection(state, dir, items, layout);
    if (next.page === state.page && next.selectedIndex === state.selectedIndex) return;
    const prevPage = state.page;
    const prevSel = state.selectedIndex;
    state = next;
    if (next.page !== prevPage) {
      renderPage();
      return;
    }
    // 同页移动:只重绘新旧两格 + 封面加载
    const page = buildPage(items, layout, state.page, state.selectedIndex);
    for (const cell of page.cells) {
      if (cell.index === prevSel || cell.index === next.selectedIndex) {
        renderCell(cell);
        ensureCover(cell);
      }
    }
    flush();
  }

  function onKey(key: string): void {
    if (!focused || destroyed) return;
    switch (key) {
      case "UP":
        move("up");
        break;
      case "DOWN":
        move("down");
        break;
      case "LEFT":
        move("left");
        break;
      case "RIGHT":
        move("right");
        break;
      case "PAGE_UP":
        move("pageUp");
        break;
      case "PAGE_DOWN":
        move("pageDown");
        break;
      case "ENTER":
      case "KP_ENTER":
      case "SPACE": {
        const album = selected();
        if (album !== null) onSelect(album);
        break;
      }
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
    for (const buf of coverState.values()) destroyScreenBuffer(buf);
    coverState.clear();
    coverInflight.clear();
  }

  function render(): void {
    measure();
    ensureScreen();
    state = clampState(state);
    renderPage();
  }

  // 应用退出(显式 exitSession / SIGINT / exit)时释放组件
  onExitCleanup(() => destroy());

  return { render, focus, destroy, selected };
}
