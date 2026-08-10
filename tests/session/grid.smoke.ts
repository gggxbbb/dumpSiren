/**
 * 03 冒烟:pty 里跑一个本地 HTTP 封面源 + 假 Store 的小规模专辑列表,
 * 验证:网格渲染不抛错、封面经 fetch→缓存→解码→blit 全链路、合成按键
 * (ENTER/Esc)与真实 pty 按键(DOWN/ENTER)驱动选中/回调、退出干净。
 *
 * 用法:tsc 编译后 node 运行(hub pty),日志里等 READY_FOR_REAL_INPUT
 * 后发 DOWN + ENTER;SMOKE_DONE 且退出码 0 = 通过。
 */
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createAlbumGrid } from "../../src/session/components/grid.js";
import {
  DEFAULT_CELL_METRICS,
  computeLayout,
} from "../../src/session/components/grid.logic.js";
import { term } from "../../src/session/terminal.js";
import type {
  LibraryRow,
  NameMatch,
  SearchHit,
  Snapshot,
  Store,
  StoredAlbum,
} from "../../src/types.js";

// ---------- 迷你 PNG 生成(无依赖) ----------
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

/** 生成纯 RGB 无压缩过滤的 PNG。 */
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
const PORT = 37821;
const coverPng = makePng(32, 32, (x, y) =>
  (x ^ y) & 8 ? [220, 60, 60] : [40, 80, 160],
);
const coverUrl = `http://127.0.0.1:${PORT}/cover.png`;
let serverHits = 0;
const server = createServer((req, res) => {
  serverHits++;
  res.writeHead(200, { "content-type": "image/png", "content-length": coverPng.length });
  res.end(coverPng);
});

function rowFor(a: StoredAlbum): LibraryRow {
  return {
    cid: `${a.cid}-s1`,
    name: a.name,
    artists: a.artists,
    albumCid: a.cid,
    albumName: a.name,
    trackNumber: 1,
    sourceUrl: null,
    lyricUrl: null,
    hasMv: false,
  };
}

const albumRows: StoredAlbum[] = [
  { cid: "a0", name: "罗德岛日常", artists: ["MSR"], coverUrl, coverDeUrl: "", intro: "", belong: "Arknights", tracks: [] },
  { cid: "a1", name: "源石技艺研究", artists: ["MSR"], coverUrl, coverDeUrl: "", intro: "", belong: "Arknights", tracks: [] },
  { cid: "a2", name: "切尔诺伯格之夜", artists: ["MSR"], coverUrl, coverDeUrl: "", intro: "", belong: "Arknights", tracks: [] },
  { cid: "a3", name: "失效封面的专辑", artists: ["MSR"], coverUrl: "http://127.0.0.1:1/nope.jpg", coverDeUrl: "", intro: "", belong: "Arknights", tracks: [] },
  { cid: "a4", name: "无封面专辑甲", artists: ["MSR"], coverUrl: "", coverDeUrl: "", intro: "", belong: "Arknights", tracks: [] },
  { cid: "a5", name: "无封面专辑乙", artists: ["MSR"], coverUrl: "", coverDeUrl: "", intro: "", belong: "Arknights", tracks: [] },
  { cid: "a6", name: "音律联觉纪念", artists: ["MSR"], coverUrl: "", coverDeUrl: "", intro: "", belong: "Arknights", tracks: [] },
  { cid: "a7", name: "深海猎人档案", artists: ["MSR"], coverUrl: "", coverDeUrl: "", intro: "", belong: "Arknights", tracks: [] },
];

const store: Store = {
  replaceAll(_snapshot: Snapshot): void {},
  getSong(_cid: string): LibraryRow | null {
    return null;
  },
  getAlbum(cid: string): StoredAlbum | null {
    return albumRows.find((a) => a.cid === cid) ?? null;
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
  library(_albumCid?: string): LibraryRow[] {
    return albumRows.map(rowFor);
  },
  close(): void {},
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main(): Promise<number> {
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));
  term.grabInput(true);
  const cacheDir = mkdtempSync(join(tmpdir(), "dumpsiren-cover-smoke-"));

  let phase: "boot" | "real" = "boot";
  let realSelected = "";
  const grid = createAlbumGrid({
    term,
    store,
    coverCacheDir: cacheDir,
    onSelect: (a) => {
      console.log(`SELECTED:${a.cid}`);
      if (phase === "real") realSelected = a.cid;
    },
    onExit: () => {
      console.log("EXIT_CALLBACK");
    },
  });
  grid.focus();
  grid.render();
  console.log(
    `GRID_RENDERED ${JSON.stringify({
      termW: term.width,
      termH: term.height,
      layout: computeLayout(
        { width: term.width, height: Math.max(1, term.height - 1) },
        DEFAULT_CELL_METRICS,
      ),
      albums: albumRows.length,
    })}`,
  );

  // 等封面加载(本地服务器被命中)
  await sleep(1200);
  if (serverHits === 0) {
    console.log("COVER_FETCH_MISS");
  } else {
    console.log(`COVER_FETCH_HITS:${serverHits}`);
  }

  // 合成按键:选中 + Esc
  term.emit("key", "ENTER");
  await sleep(200);
  term.emit("key", "ESCAPE");
  await sleep(200);

  // 真实 pty 输入阶段:由外部(hub)发 DOWN + ENTER
  grid.focus();
  phase = "real";
  console.log("READY_FOR_REAL_INPUT");
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && realSelected === "") {
    await sleep(100);
  }
  if (realSelected === "") console.log("REAL_INPUT_TIMEOUT");

  console.log(`COVER_HITS:${serverHits}`);
  console.log("SMOKE_DONE");
  grid.destroy();
  server.close();
  term.grabInput(false);
  term.styleReset();
  return realSelected === "" ? 2 : 0;
}

void main().then((code) => process.exit(code));
