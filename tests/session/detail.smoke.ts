/**
 * 04 冒烟:pty 里跑一个本地 HTTP 封面源 + 假 Store 的详情面板,验证:
 * - 封面大图:fetch → 缓存 → ScreenBufferHD.loadImage 解码 → blit 全链路;
 *   无封面专辑走占位框(♪ 无封面)不抛错;
 * - 专辑信息(名/艺术家/简介)与曲目列表渲染不抛错;
 * - 多选:合成按键 DOWN/SPACE 切换选中、A 全选、N 全不选、选中计数与
 *   selectedSongs() 顺序;ENTER 触发 onDownload(选中曲目)、ESC 触发 onExit;
 * - 状态标注:预置 wav 文件 → 已下载;statusOverrides → 下载中/失败;
 *   updateStatus() 替换覆盖后重绘不抛错。
 *
 * 用法:node tests/session/detail.smoke.ts(pty 中运行,node ≥ 22.6 原生
 * 类型剥离)。日志里等 READY_FOR_REAL_INPUT 后可发真实按键;SMOKE_DONE
 * 且退出码 0 = 通过。
 */
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import terminalKit from "terminal-kit";
import { targetPath } from "../../src/download/downloader.js";
import { createDetailPanel } from "../../src/session/components/detail.js";
import {
  buildTrackItems,
  emptyStatusOverrides,
  type DownloadStatusOverrides,
} from "../../src/session/components/detail.logic.js";
import { term } from "../../src/session/terminal.js";
import type {
  LibraryRow,
  NameMatch,
  SearchHit,
  Snapshot,
  Store,
  StoredAlbum,
} from "../../src/types.js";

// ---------- 迷你 PNG 生成(无依赖,同 grid.smoke) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(...parts: Buffer[]): number {
  let c = 0xffffffff;
  for (const part of parts) {
    for (const b of part) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeBuf, data));
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makePng(
  width: number,
  height: number,
  px: (x: number, y: number) => [number, number, number],
): Buffer {
  const rowLen = 1 + width * 3;
  const raw = Buffer.alloc(height * rowLen);
  for (let y = 0; y < height; y++) {
    raw[y * rowLen] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const [r, g, b] = px(x, y);
      const o = y * rowLen + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- 假 Store + 本地封面源 ----------
const PORT = 37822;
const coverPng = makePng(64, 64, (x, y) =>
  (x ^ y) & 8 ? [180, 90, 200] : [30, 40, 90],
);
const coverUrl = `http://127.0.0.1:${PORT}/cover.png`;
let serverHits = 0;
const server = createServer((req, res) => {
  serverHits++;
  res.writeHead(200, { "content-type": "image/png", "content-length": coverPng.length });
  res.end(coverPng);
});

interface FakeAlbum {
  cid: string;
  name: string;
  intro: string;
  coverUrl: string;
  tracks: Array<{ cid: string; name: string; artists: string[]; trackNumber: number }>;
}

const albums: FakeAlbum[] = [
  {
    cid: "a0",
    name: "测试专辑",
    intro: "这是一段用于验证详情面板简介截断的专辑简介文本,应该被截断显示。",
    coverUrl,
    tracks: [
      { cid: "t0", name: "夜航星", artists: ["MSR"], trackNumber: 1 },
      { cid: "t1", name: "春弦", artists: ["MSR"], trackNumber: 2 },
      { cid: "t2", name: "长夜临光", artists: ["MSR"], trackNumber: 3 },
      { cid: "t3", name: "点燃星火", artists: ["MSR"], trackNumber: 4 },
    ],
  },
  {
    cid: "a1",
    name: "无封面专辑",
    intro: "",
    coverUrl: "",
    tracks: [
      { cid: "u0", name: "单曲甲", artists: ["MSR"], trackNumber: 1 },
      { cid: "u1", name: "单曲乙", artists: ["MSR"], trackNumber: 2 },
    ],
  },
];

function rowFor(t: FakeAlbum["tracks"][number], album: FakeAlbum): LibraryRow {
  return {
    cid: t.cid,
    name: t.name,
    artists: t.artists,
    albumCid: album.cid,
    albumName: album.name,
    trackNumber: t.trackNumber,
    sourceUrl: "https://example.com/a.mp3",
    lyricUrl: null,
    hasMv: false,
  };
}

const store: Store = {
  replaceAll(_snapshot: Snapshot): void {},
  getSong(_cid: string): LibraryRow | null {
    return null;
  },
  getAlbum(cid: string): StoredAlbum | null {
    const a = albums.find((x) => x.cid === cid);
    if (a === undefined) return null;
    return {
      cid: a.cid,
      name: a.name,
      artists: ["MSR"],
      coverUrl: a.coverUrl,
      coverDeUrl: "",
      intro: a.intro,
      belong: "Arknights",
      tracks: a.tracks.map((t) => ({ cid: t.cid, trackNumber: t.trackNumber })),
    };
  },
  search(_query: string, _limit: number): SearchHit[] {
    return [];
  },
  matchNames(_options: {
    pattern: string;
    mode: "glob" | "substring";
    scope: "songs" | "albums" | "both";
  }): NameMatch[] {
    return [];
  },
  library(albumCid?: string): LibraryRow[] {
    if (albumCid === undefined) return albums.flatMap((a) => a.tracks.map((t) => rowFor(t, a)));
    const a = albums.find((x) => x.cid === albumCid);
    return a === undefined ? [] : a.tracks.map((t) => rowFor(t, a));
  },
  close(): void {},
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main(): Promise<number> {
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));
  term.grabInput(true);

  // 下载目录:预置 t0 的 wav → 状态标注「已下载」
  const dlDir = mkdtempSync(join(tmpdir(), "dumpsiren-detail-dl-"));
  const cacheDir = mkdtempSync(join(tmpdir(), "dumpsiren-detail-cover-"));
  const a0 = albums[0]!;
  const t0Row = rowFor(a0.tracks[0]!, a0);
  const wavPath = targetPath(t0Row, dlDir, "wav");
  mkdirSync(dirname(wavPath), { recursive: true });
  writeFileSync(wavPath, "fake-audio");

  const overrides: DownloadStatusOverrides = {
    downloading: new Set(["t2"]),
    failed: new Map([["t3", "模拟失败"]]),
  };

  let downloadCalls = 0;
  let lastDownload: string[] = [];
  let exitCalls = 0;
  const panelW = Math.max(24, Math.floor(term.width / 3));
  const panelH = Math.max(10, term.height - 8);

  const panel = createDetailPanel({
    term,
    store,
    album: { cid: "a0", name: "测试专辑", artists: ["MSR"], coverUrl },
    downloadDir: dlDir,
    coverCacheDir: cacheDir,
    statusOverrides: overrides,
    width: panelW,
    height: panelH,
    onDownload: (songs) => {
      downloadCalls++;
      lastDownload = songs.map((s) => s.cid);
      console.log(`DOWNLOAD_CALLED:${lastDownload.join(",")}`);
    },
    onExit: () => {
      exitCalls++;
      console.log("EXIT_CALLBACK");
    },
  });
  panel.focus();
  panel.render();

  const tracks = store.library("a0");
  const statusLine = buildTrackItems(tracks, dlDir, (p) => p === targetPath(t0Row, dlDir, "wav") || p === targetPath(t0Row, dlDir, "flac"), overrides)
    .map((i) => `${i.cid}:${i.status}${i.error !== null ? `(${i.error})` : ""}`)
    .join(",");
  console.log(`STATUS_LINE:${statusLine}`);
  console.log(
    `PANEL_RENDERED ${JSON.stringify({ termW: term.width, termH: term.height, panelW, panelH, tracks: tracks.length })}`,
  );

  // 等封面加载(本地服务器被命中)
  await sleep(1200);
  console.log(serverHits === 0 ? "COVER_FETCH_MISS" : `COVER_FETCH_HITS:${serverHits}`);

  // 合成按键:DOWN 到 t1 → 空格选中 → 计数/列表
  term.emit("key", "DOWN");
  await sleep(120);
  term.emit("key", "SPACE");
  await sleep(120);
  console.log(`AFTER_SPACE_T1:${panel.selectedSongs().map((s) => s.cid).join(",")}`);
  // DOWN DOWN 到 t3 → 空格选中(t1 保持)
  term.emit("key", "DOWN");
  await sleep(120);
  term.emit("key", "DOWN");
  await sleep(120);
  term.emit("key", "SPACE");
  await sleep(120);
  console.log(`AFTER_SPACE_T3:${panel.selectedSongs().map((s) => s.cid).join(",")}`);
  // ENTER → onDownload(t1,t3)
  term.emit("key", "ENTER");
  await sleep(120);
  if (downloadCalls !== 1 || lastDownload.join(",") !== "t1,t3") {
    console.log(`DOWNLOAD_MISMATCH:${downloadCalls}:${lastDownload.join(",")}`);
    panel.destroy();
    server.close();
    term.grabInput(false);
    term.styleReset();
    return 2;
  }
  // A 全选 / N 全不选
  term.emit("key", "a");
  await sleep(120);
  console.log(`AFTER_SELECT_ALL:${panel.selectedSongs().map((s) => s.cid).join(",")}`);
  term.emit("key", "n");
  await sleep(120);
  console.log(`AFTER_SELECT_NONE:${panel.selectedSongs().length}`);
  // 空选中按 ENTER 不应触发下载
  term.emit("key", "ENTER");
  await sleep(120);
  if (downloadCalls !== 1) {
    console.log(`EMPTY_ENTER_TRIGGERED_DOWNLOAD:${downloadCalls}`);
    panel.destroy();
    server.close();
    term.grabInput(false);
    term.styleReset();
    return 2;
  }
  // updateStatus:清空覆盖后重绘不抛错
  panel.updateStatus(emptyStatusOverrides());
  await sleep(120);
  console.log("UPDATE_STATUS_OK");

  // 无封面专辑 → 占位框路径
  const panel2 = createDetailPanel({
    term,
    store,
    album: { cid: "a1", name: "无封面专辑", artists: ["MSR"], coverUrl: null },
    downloadDir: dlDir,
    coverCacheDir: cacheDir,
    width: panelW,
    height: panelH,
    onDownload: () => {},
    onExit: () => {},
  });
  panel2.focus();
  panel2.render();
  term.emit("key", "DOWN");
  await sleep(120);
  term.emit("key", "SPACE");
  await sleep(120);
  console.log(`PLACEHOLDER_SELECTED:${panel2.selectedSongs().map((s) => s.cid).join(",")}`);
  panel2.destroy();

  // 合成模式:screen 提供时只 blit 进主屏缓冲,由主屏统一 flush
  const parent = new terminalKit.ScreenBufferHD({
    width: panelW,
    height: panelH,
    dst: term,
    blending: true,
  });
  const panel3 = createDetailPanel({
    term,
    store,
    album: { cid: "a0", name: "测试专辑", artists: ["MSR"], coverUrl },
    downloadDir: dlDir,
    coverCacheDir: cacheDir,
    screen: parent,
    x: 0,
    y: 0,
    width: panelW,
    height: panelH,
    onDownload: () => {},
    onExit: () => {},
  });
  panel3.render();
  parent.draw({ delta: true });
  await sleep(150);
  panel3.destroy();
  (parent as unknown as { destroy?: () => void }).destroy?.();
  console.log("COMPOSITE_RENDER_OK");

  // ESC → onExit
  panel.focus();
  term.emit("key", "ESCAPE");
  await sleep(120);
  if (exitCalls !== 1) {
    console.log(`EXIT_MISS:${exitCalls}`);
    panel.destroy();
    server.close();
    term.grabInput(false);
    term.styleReset();
    return 2;
  }

  // 真实 pty 输入阶段(观察,不强求):外部(hub)可发 DOWN/SPACE/ENTER/ESC
  panel.focus();
  console.log("READY_FOR_REAL_INPUT");
  const deadline = Date.now() + 6000;
  let realObserved = false;
  while (Date.now() < deadline) {
    await sleep(100);
    if (downloadCalls > 1 || exitCalls > 1) {
      realObserved = true;
      break;
    }
  }
  console.log(realObserved ? "REAL_INPUT_OBSERVED" : "REAL_INPUT_TIMEOUT");

  console.log(`COVER_HITS:${serverHits}`);
  console.log("SMOKE_DONE");
  panel.destroy();
  server.close();
  term.grabInput(false);
  term.styleReset();
  return 0;
}

void main().then((code) => process.exit(code));
