/**
 * 搜索视图(票 05):独立视图 = 输入查询(terminal-kit inputField)+
 * 结果按专辑分组展示(组头封面缩略图 + 专辑名 + 艺术家,组内曲目带命中标注)。
 *
 * 布局(1 基行号):
 *   y1  标题(输入态:`搜索`;结果态:`搜索 · 「query」`)
 *   y2  提示/统计(输入态:快捷键提示;结果态:共 N 首 · 分成 M 组)
 *   y3  输入态:提示词 + inputField;结果态:结果区顶部
 *   y3..H-1  结果区(组头 2 行:封面 6×2 + 右侧组名,组内曲目行,组间空行)
 *   yH  结果态操作提示条(含已选计数)
 *
 * 交互:
 *   - 输入态:Enter 提交查询 / Esc 返回(abort 输入后 onExit);其余按键由
 *     inputField 处理。
 *   - 结果态:↑↓ 浏览曲目(跳过组头)、Enter 进详情(onOpenAlbum)、
 *     空格多选曲目、D 下载选中(onDownloadSongs)、Esc 返回(onExit)。
 *
 * 中文输入(IME)验证结论 —— 见本文件末尾「IME 输入验证记录」。
 *
 * 本票不做视图路由接线(07 统一做);组件自带键盘监听(focus 后生效,
 * 与 grid.ts 同款模式)。按键事件顺序:本组件的监听在 focus() 里先于
 * inputField 注册(EventEmitter 按注册序派发),因此输入期间 Esc 由本组件
 * 先截获(abort + onExit),Enter 等其余按键放行给 inputField;CTRL_C
 * 一律不消费,交给应用层退出。
 *
 * 07 接线注意:app.ts 的全局 key 监听注册早于本组件,若由 app 层统一分发
 * ESCAPE(子视图 → 主屏),需保证同一按键只触发一次导航(路由 key 给本组件
 * 的 onExit 或 app 层处理二选一),避免 Esc 双重返回。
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
import {
  buildSearchResult,
  normalizeQuery,
  type AnnotatedHit,
  type SearchGroup,
  type SearchResult,
} from "./search.logic.js";

/** Promise.withResolvers 运行时 API(Node ≥ 20.12)的类型补丁(同 grid.ts)。 */
declare global {
  interface PromiseConstructor {
    withResolvers<T>(): {
      promise: Promise<T>;
      resolve: (value: T | PromiseLike<T>) => void;
      reject: (reason?: unknown) => void;
    };
  }
}

/** 视图发往 app 层的回调(视图切换保持薄回调)。 */
export interface SearchViewCallbacks {
  /** 回车选中曲目 → 打开其所属专辑详情(04 详情面板);散曲的 albumCid 为 null。 */
  onOpenAlbum(album: {
    cid: string | null;
    name: string;
    artists: readonly string[];
    coverUrl: string | null;
  }): void;
  /** 下载选中的曲目(D 键;已按结果顺序排列)。 */
  onDownloadSongs(songs: LibraryRow[]): void;
  /** Esc 返回主屏。 */
  onExit(): void;
}

export interface SearchViewOptions extends SearchViewCallbacks {
  term: Terminal;
  store: Store;
  /** store.search 的命中上限;缺省 100。 */
  limit?: number;
  /** 封面缓存目录;缺省 os.tmpdir()/dumpsiren-covers(与网格共享)。 */
  coverCacheDir?: string;
  /** 每次搜索完成后的观察钩子(冒烟/联调用)。 */
  onSearch?: (result: SearchResult) => void;
}

export interface SearchView {
  /** 全量重绘(进入 / resize);输入态只重绘静态区,不打断进行中的 inputField。 */
  render(): void;
  /** 接管输入:进入时清屏并启动 inputField / 恢复结果渲染。 */
  focus(): void;
  /** 释放输入与封面资源;幂等;注册了退出清理。 */
  destroy(): void;
  /** 当前选中曲目所属专辑(供主屏网格联动);无结果/无选中时为 null。 */
  selectedAlbum(): {
    cid: string | null;
    name: string;
    artists: readonly string[];
    coverUrl: string | null;
  } | null;
}

/** 行号常量(1 基)。 */
const INPUT_Y = 3;
const RESULTS_TOP = 3;
/** 组头封面缩略图尺寸(格)。 */
const COVER_W = 6;
const COVER_H = 2;
const COVER_X = 2;

/** 转义 terminal-kit markup 的脱字符。 */
function escapeMarkup(text: string): string {
  return text.replace(/\^/g, "^^");
}

function destroyScreenBuffer(buf: ScreenBufferHD | null | undefined): void {
  (buf as unknown as { destroy?: () => void } | null | undefined)?.destroy?.();
}

/**
 * 按显示宽度截断字符串(复刻主屏 truncateToWidth 的语义,本视图独立使用)。
 */
function truncateWidth(text: string, maxWidth: number): string {
  let width = 0;
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const w = code > 0xff && !(code >= 0x2500 && code <= 0x259f) ? 2 : 1;
    if (width + w > maxWidth) break;
    out += ch;
    width += w;
  }
  return out;
}

/** 结果文档里的一行(组头或曲目)。 */
type DocRow =
  | { kind: "header"; group: SearchGroup; line: number }
  | { kind: "song"; group: SearchGroup; hit: AnnotatedHit; line: number };

export function createSearchView(opts: SearchViewOptions): SearchView {
  const { term, store, onOpenAlbum, onDownloadSongs, onExit, onSearch } = opts;
  const limit = opts.limit ?? 100;
  const cacheDir = opts.coverCacheDir ?? join(tmpdir(), "dumpsiren-covers");

  type Phase = "input" | "results";
  let phase: Phase = "input";
  let query = "";
  let result: SearchResult | null = null;
  /** 结果文档(组头 + 曲目行),结果态渲染输入。 */
  let doc: DocRow[] = [];
  /** 曲目行列表(导航对象;跳过组头)。 */
  let songRows: Array<{ group: SearchGroup; hit: AnnotatedHit; line: number }> = [];
  /** 当前选中曲目在 songRows 中的下标。 */
  let selection = 0;
  /** 结果区滚动偏移(结果文档行号)。 */
  let scrollTop = 0;
  /** 已选曲目 CID 集合(空格多选,D 下载)。 */
  const selectedSongs = new Set<string>();

  let inputController: { abort(): void } | null = null;
  let keyAttached = false;
  let destroyed = false;

  /** 封面解码缓冲:albumCid → 解码结果;null = 缺图/失败。 */
  const coverState = new Map<string, ScreenBufferHD | null>();
  const coverInflight = new Set<string>();
  const coverFileCache = new Map<string, Promise<string | null>>();

  /** 封面 URL 解析(与网格共用同一缓存目录,命中即复用)。 */
  function coverUrlFor(albumCid: string): string | null {
    return store.getAlbum(albumCid)?.coverUrl ?? null;
  }

  function coverExtensionOf(url: string): string {
    try {
      return extname(new URL(url).pathname) || ".jpg";
    } catch {
      return ".jpg";
    }
  }

  /** 下载封面到缓存目录(URL 哈希文件名);已存在则直接复用。失败返回 null。 */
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
      { shrink: { width: COVER_W, height: COVER_H * 2 } },
      (err, image) => {
        if (err !== null && err !== undefined) resolve(null);
        else resolve(image ?? null);
      },
    );
    return promise;
  }

  async function loadCoverBuffer(albumCid: string): Promise<ScreenBufferHD | null> {
    const url = coverUrlFor(albumCid);
    if (url === null) return null;
    const file = await coverFileFor(url);
    if (file === null) return null;
    return decodeCover(file);
  }

  /** 组头封面异步加载:解码成功后重绘整页(命中/失败都缓存,不重复加载)。 */
  function ensureCover(group: SearchGroup): void {
    if (group.albumCid === null) return;
    const cid = group.albumCid;
    if (coverState.has(cid) || coverInflight.has(cid)) return;
    coverInflight.add(cid);
    void loadCoverBuffer(cid).then((buf) => {
      coverState.set(cid, buf);
      coverInflight.delete(cid);
      if (!destroyed && phase === "results") renderResults();
    });
  }

  /** 画标题行(y1)。 */
  function drawTitle(): void {
    term.moveTo(1, 1).eraseLine();
    if (phase === "input") {
      term(`^+^W${STRINGS.app.views.search}^:`);
    } else {
      term(`^+^W${STRINGS.app.views.search} ^K· 「${escapeMarkup(query)}」^:`);
    }
  }

  /** 画 y2 行(输入态提示 / 结果态统计)。 */
  function drawSubtitle(): void {
    term.moveTo(1, 2).eraseLine();
    if (result === null) {
      term(`^K${STRINGS.search.inputHint}^:`);
      return;
    }
    const stats = `${STRINGS.search.resultCount(result.total)} · ${STRINGS.search.groupCount(result.groupCount)}`;
    term(`^K${stats}^:`);
  }

  /** 底部操作提示条(yH,结果态)。 */
  function drawHintBar(): void {
    const sel =
      selectedSongs.size > 0
        ? ` ${STRINGS.search.selectedCount(selectedSongs.size)}`
        : "";
    const line = `${STRINGS.search.hint}${sel}`;
    const fit = truncateWidth(line, Math.max(1, term.width));
    term.moveTo(1, term.height).eraseLine();
    term(`^#^K^+^W${fit}${" ".repeat(Math.max(0, term.width - widthOf(fit)))}^:`);
  }

  /** 终端显示宽度(供提示条补齐)。 */
  function widthOf(text: string): number {
    let width = 0;
    for (const ch of text) {
      const code = ch.codePointAt(0) ?? 0;
      width += code > 0xff && !(code >= 0x2500 && code <= 0x259f) ? 2 : 1;
    }
    return width;
  }

  /** 组头:封面占位(异步解码后覆盖)+ 右侧专辑名 + 艺术家。 */
  function drawHeader(group: SearchGroup, y: number): void {
    ensureCover(group);
    const buf = group.albumCid === null ? undefined : coverState.get(group.albumCid);
    const px = COVER_X + Math.floor(COVER_W / 2);
    term.moveTo(px, y).dim("♪");
    term.moveTo(COVER_X, y + 1).dim(" ".repeat(COVER_W));
    if (buf !== undefined && buf !== null) {
      buf.draw({ dst: term, x: COVER_X, y, blending: true });
    }
    const prefix = group.albumCid === null ? `[${STRINGS.search.singlePrefix}] ` : "";
    const artistText = group.artists.join("/");
    const artistSuffix = artistText.length > 0 ? ` · ${artistText}` : "";
    const nameWidth = Math.max(
      1,
      term.width - (COVER_X + COVER_W + 2) - widthOf(artistSuffix) - widthOf(prefix) - 2,
    );
    const name = escapeMarkup(truncateWidth(group.albumName, nameWidth));
    const prefixMarkup = prefix.length > 0 ? `^K${escapeMarkup(prefix)}` : "";
    const artistMarkup = artistSuffix.length > 0 ? ` ^K· ${escapeMarkup(artistText)}` : "";
    term.moveTo(COVER_X + COVER_W + 2, y)(
      `${prefixMarkup}^+^W${name}${artistMarkup}^:`,
    );
  }

  /** 曲目行:选中反转高亮,入队勾选,命中字段标注。 */
  function drawSongRow(
    group: SearchGroup,
    hit: AnnotatedHit,
    y: number,
    isSelected: boolean,
  ): void {
    const inQueue = selectedSongs.has(hit.cid);
    const tags: string[] = [];
    if (hit.hitFields.includes("artists")) tags.push(STRINGS.search.fieldArtist);
    if (hit.hitFields.includes("albumName")) tags.push(STRINGS.search.fieldAlbum);
    const tagText = tags.length > 0 ? STRINGS.search.hitBy(tags.join("/")) : "";
    const mark = inQueue ? "✓ " : "♪ ";
    const nameW = Math.max(1, term.width - 4 - widthOf(mark) - widthOf(tagText));
    const rawName = truncateWidth(hit.name, nameW);
    const name = escapeMarkup(rawName);
    const nameStyle = hit.hitFields.includes("name") ? "^+" : "^-";
    const tagStyle = tagText.length > 0 ? `^K${escapeMarkup(tagText)}` : "";
    const visible = `${mark}${rawName}${tagText}`;
    const pad = Math.max(0, term.width - widthOf(visible));
    const text = `${isSelected ? "^!" : ""} ${mark}${nameStyle}${name}${tagStyle}`;
    term.moveTo(1, y).eraseLine();
    term(`${text}${" ".repeat(pad)}^:`);
  }

  /** 清空结果区(y3..H)。 */
  function clearResultsArea(): void {
    for (let y = RESULTS_TOP; y <= term.height; y++) {
      term.moveTo(1, y).eraseLine();
    }
  }

  /** 保证选中曲目行在可视区内,滚动 scrollTop。 */
  function ensureVisible(): void {
    const row = songRows[selection];
    if (row === undefined) return;
    const viewH = Math.max(1, term.height - RESULTS_TOP);
    if (row.line < scrollTop) scrollTop = row.line;
    else if (row.line >= scrollTop + viewH) scrollTop = row.line - viewH + 1;
  }

  /** 结果态全量重绘。 */
  function renderResults(): void {
    if (destroyed) return;
    clearResultsArea();
    drawTitle();
    drawSubtitle();
    if (result === null || result.groups.length === 0) {
      term.moveTo(2, RESULTS_TOP + 1).dim(STRINGS.search.noResults(query));
      return;
    }
    const viewH = Math.max(1, term.height - RESULTS_TOP);
    for (const row of doc) {
      const y = RESULTS_TOP + (row.line - scrollTop);
      if (y < RESULTS_TOP || y >= RESULTS_TOP + viewH) continue;
      if (row.kind === "header") {
        drawHeader(row.group, y);
      } else {
        drawSongRow(row.group, row.hit, y, songRows[selection]?.hit.cid === row.hit.cid);
      }
    }
    drawHintBar();
  }

  /** 构建结果文档与曲目行索引(组头 + 曲目 + 组间空行)。 */
  function buildDoc(r: SearchResult): void {
    const rows: DocRow[] = [];
    let line = 0;
    for (const group of r.groups) {
      rows.push({ kind: "header", group, line });
      line += 1;
      for (const hit of group.songs) {
        rows.push({ kind: "song", group, hit, line });
        line += 1;
      }
      line += 1; // 组间空行
    }
    doc = rows;
    songRows = rows.filter(
      (row): row is { kind: "song"; group: SearchGroup; hit: AnnotatedHit; line: number } =>
        row.kind === "song",
    );
  }

  /** 提交查询:store.search → 分组 → 结果态渲染。 */
  function runSearch(q: string): void {
    query = q;
    const hits = store.search(q, limit);
    result = buildSearchResult(hits, q, coverUrlFor);
    buildDoc(result);
    selection = 0;
    scrollTop = 0;
    selectedSongs.clear();
    phase = "results";
    onSearch?.(result);
    renderResults();
  }

  /** 启动输入(inputField);showHint 为 false 时保留 y2 上的提示(空查询重试)。 */
  function startInput(showHint: boolean): void {
    inputController?.abort();
    inputController = null;
    if (showHint) {
      drawTitle();
      drawSubtitle();
    }
    term.moveTo(1, INPUT_Y).eraseLine();
    term(`^W${STRINGS.search.prompt}`);
    const controller = term.inputField(
      {
        cancelable: true,
        maxLength: 200,
        minLength: 0,
        style: term.brightWhite,
        hintStyle: term.dim,
      },
      (error, value) => {
        inputController = null;
        if (error !== undefined && error !== null) return;
        const q = normalizeQuery(value ?? "");
        if (q === "") {
          term.moveTo(1, 2).eraseLine();
          term(`^K${STRINGS.search.emptyQuery}^:`);
          startInput(false);
          return;
        }
        runSearch(q);
      },
    );
    inputController = controller;
  }

  /** 结果态导航:选中移动 ±1(跳过组头)。 */
  function move(delta: number): void {
    if (songRows.length === 0) return;
    const next = Math.min(Math.max(selection + delta, 0), songRows.length - 1);
    if (next === selection) return;
    selection = next;
    ensureVisible();
    renderResults();
  }

  function openAlbum(): void {
    const row = songRows[selection];
    if (row === undefined) return;
    onOpenAlbum({
      cid: row.group.albumCid,
      name: row.group.albumName,
      artists: row.group.artists,
      coverUrl: row.group.coverUrl,
    });
  }

  function downloadSelected(): void {
    if (selectedSongs.size === 0) return;
    const songs = songRows
      .filter((row) => selectedSongs.has(row.hit.cid))
      .map((row) => row.hit);
    onDownloadSongs(songs);
  }

  function onKey(key: string): void {
    if (destroyed) return;
    if (phase === "input") {
      // 输入期间 Esc:abort 输入并返回;其余按键(inputField 处理)放行,
      // CTRL_C 不消费交给应用退出。
      if (key === "ESCAPE") {
        inputController?.abort();
        inputController = null;
        onExit();
      }
      return;
    }
    switch (key) {
      case "UP":
        move(-1);
        break;
      case "DOWN":
        move(1);
        break;
      case "ENTER":
      case "KP_ENTER":
        openAlbum();
        break;
      case "SPACE":
      case " ":
        {
          const row = songRows[selection];
          if (row === undefined) break;
          if (selectedSongs.has(row.hit.cid)) selectedSongs.delete(row.hit.cid);
          else selectedSongs.add(row.hit.cid);
          renderResults();
        }
        break;
      case "d":
      case "D":
        downloadSelected();
        break;
      case "ESCAPE":
        onExit();
        break;
      default:
        // 未消费按键(含 CTRL_C)放行给应用层
        break;
    }
  }

  function render(): void {
    if (destroyed) return;
    if (phase === "input") {
      drawTitle();
      drawSubtitle();
      if (inputController === null) startInput(true);
      // inputController 非空:进行中的输入由 inputField 管理,勿重画 y3 及以下
    } else {
      renderResults();
    }
  }

  function focus(): void {
    if (destroyed) return;
    if (!keyAttached) {
      keyAttached = true;
      term.on("key", onKey);
    }
    if (phase === "input") {
      term.clear();
      startInput(true);
    } else {
      render();
    }
  }

  function selectedAlbum(): {
    cid: string | null;
    name: string;
    artists: readonly string[];
    coverUrl: string | null;
  } | null {
    const row = songRows[selection];
    if (row === undefined) return null;
    return {
      cid: row.group.albumCid,
      name: row.group.albumName,
      artists: row.group.artists,
      coverUrl: row.group.coverUrl,
    };
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    inputController?.abort();
    inputController = null;
    if (keyAttached) {
      keyAttached = false;
      term.off("key", onKey);
    }
    for (const buf of coverState.values()) destroyScreenBuffer(buf);
    coverState.clear();
    coverInflight.clear();
  }

  // 应用退出(显式 exitSession / SIGINT / exit)时释放组件
  onExitCleanup(() => destroy());

  return { render, focus, destroy, selectedAlbum };
}

/**
 * ── IME 输入验证记录(票 05 checklist「搜索输入(含中文)」)──
 *
 * 结论:terminal-kit 的 inputField 支持中文输入,「不支持 IME」不成立;
 * 但能力边界需要如实记录:
 *
 * 1. 机制(源码验证):
 *    - IME 候选/上屏 UI 由终端模拟器(Windows Terminal / iTerm2 /
 *      GNOME Terminal 等)负责,应用只看到「上屏后的最终文本」——
 *      这是终端应用的通行模型,不是缺陷。
 *    - 上屏文本以 UTF-8 字节写入 stdin;terminal-kit 的 key 解析器
 *      (lib/Terminal.js)按多字节序列解码为单字符事件,
 *      data.isCharacter = true。
 *    - inputField(lib/inputField.js onKey)对 isCharacter 事件逐个
 *      插入输入串并回显 —— 中文逐字插入可用。
 *    - terminal-kit 未启用 bracketed paste,粘贴同样以纯字符事件到达,
 *      与 IME 上屏走同一条路径。
 * 2. 限制(如实记录):
 *    - 应用内看不到 IME 候选窗/未上屏拼音(候选窗是终端层 UI)。
 *    - 终端侧无 IME 的环境(个别老式 SSH/console 宿主)不会送达上屏文本,
 *      兜底是粘贴(Ctrl+V / 右键),路径同上。
 * 3. 验证:冒烟(search.smoke.ts)经真实 pty 输入 CJK 查询词,断言
 *    store.search 收到完整中文查询(而非乱码),结果分组渲染正常。
 */
