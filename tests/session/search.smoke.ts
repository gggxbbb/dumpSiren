/**
 * 05 冒烟:真实 pty 里驱动搜索视图 —— 经 pty 输入中文查询(验证 IME
 * 上屏/粘贴路径:UTF-8 多字节 → terminal-kit 解码为单字符事件 →
 * inputField 插入)、回车搜索、结果按专辑分组渲染、合成按键驱动
 * 浏览/多选/下载/进详情/Esc 返回,封面经本地 HTTP 源走 fetch→缓存→
 * ScreenBufferHD 解码→blit 全链路。
 *
 * 用法:tsc 编译后 node 运行(hub pty),日志里等 READY_FOR_REAL_INPUT
 * 后发 `测试` + ENTER;SMOKE_DONE 且退出码 0 = 通过。
 */
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createSearchView } from "../../src/session/views/search.js";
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
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- 假 Store + 本地封面源 ----------
const PORT = 37823;
const covers: Record<string, Buffer> = {
  "/a.png": makePng(24, 24, (x, y) => ((x ^ y) & 8 ? [220, 60, 60] : [60, 20, 20])),
  "/b.png": makePng(24, 24, (x, y) => ((x ^ y) & 8 ? [60, 120, 220] : [20, 40, 90])),
};
let serverHits = 0;
const server = createServer((req, res) => {
  serverHits++;
  const body = covers[req.url ?? ""];
  if (body === undefined) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { "content-type": "image/png", "content-length": body.length });
  res.end(body);
});

function hit(
  cid: string,
  name: string,
  albumCid: string | null,
  albumName: string | null,
  artists: string[],
  rank: number,
): SearchHit {
  return {
    cid,
    name,
    artists,
    albumCid,
    albumName,
    trackNumber: 1,
    sourceUrl: null,
    lyricUrl: null,
    hasMv: false,
    rank,
  };
}

const HITS: SearchHit[] = [
  hit("s1", "晨光·测试", "a1", "浮生听风", ["测试歌手"], 1),
  hit("s2", "暮色", "a1", "浮生听风", ["测试歌手"], 2),
  hit("s3", "极夜", "a2", "星海·测试", ["歌手乙"], 3),
  hit("s4", "单曲测试", null, null, ["歌手丙"], 4),
];

const albums: StoredAlbum[] = [
  {
    cid: "a1",
    name: "浮生听风",
    artists: ["测试歌手"],
    coverUrl: `http://127.0.0.1:${PORT}/a.png`,
    coverDeUrl: "",
    intro: "",
    belong: "",
    tracks: [],
  },
  {
    cid: "a2",
    name: "星海·测试",
    artists: ["歌手乙"],
    coverUrl: `http://127.0.0.1:${PORT}/b.png`,
    coverDeUrl: "",
    intro: "",
    belong: "",
    tracks: [],
  },
];

const queries: string[] = [];
const store: Store = {
  replaceAll(_snapshot: Snapshot): void {},
  getSong(_cid: string): LibraryRow | null {
    return null;
  },
  getAlbum(cid: string): StoredAlbum | null {
    return albums.find((a) => a.cid === cid) ?? null;
  },
  search(query: string, _limit: number): SearchHit[] {
    queries.push(query);
    return query.trim() === "" ? [] : HITS;
  },
  matchNames(_options: {
    pattern: string;
    mode: "glob" | "substring";
    scope: "songs" | "albums" | "both";
  }): NameMatch[] {
    return [];
  },
  library(_albumCid?: string): LibraryRow[] {
    return [];
  },
  close(): void {},
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main(): Promise<number> {
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));
  term.grabInput(true);
  return runSmoke();
}

/** 冒烟主流程:建视图 → 等 pty 中文输入完成搜索 → 合成按键交互 → 断言。 */
async function runSmoke(): Promise<number> {
  const openedAlbums: Array<{ cid: string | null; name: string }> = [];
  const downloaded: string[][] = [];
  let exitCalled = false;
  let searchDone = false;

  const view = createSearchView({
    term,
    store,
    coverCacheDir: mkdtempSync(join(tmpdir(), "dumpsiren-search-smoke-")),
    onOpenAlbum: (album) => {
      openedAlbums.push({ cid: album.cid, name: album.name });
      console.log(`OPEN_ALBUM:${album.cid ?? "-"}:${album.name}`);
    },
    onDownloadSongs: (songs) => {
      downloaded.push(songs.map((s) => s.cid));
      console.log(`DOWNLOAD_SELECTED:${songs.map((s) => s.cid).join(",")}`);
    },
    onExit: () => {
      exitCalled = true;
      console.log("EXIT_CALLBACK");
    },
    onSearch: (result) => {
      searchDone = true;
      console.log(
        `SEARCH_DONE ${JSON.stringify({ query: result.query, total: result.total, groups: result.groupCount })}`,
      );
    },
  });

  view.focus();
  console.log(
    `SEARCH_VIEW_READY ${JSON.stringify({ termW: term.width, termH: term.height })}`,
  );
  console.log("READY_FOR_REAL_INPUT");

  // 等真实 pty 输入(测试 + ENTER)完成搜索(IME 上屏/粘贴路径:UTF-8 多字节 → 单字符事件)
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !searchDone) {
    await sleep(100);
  }
  if (!searchDone) {
    console.log("REAL_INPUT_TIMEOUT");
    console.log(`QUERIES:${JSON.stringify(queries)}`);
    view.destroy();
    term.grabInput(false);
    term.styleReset();
    return 2;
  }

  // 结果态:合成按键驱动交互(空格用真实字符 ' ',与 pty 行为一致)
  term.emit("key", "ENTER"); // 选中曲目 0(晨光·测试)→ 打开专辑 a1
  await sleep(150);
  term.emit("key", "DOWN"); // 曲目 1(暮色)
  await sleep(80);
  term.emit("key", " "); // 多选 s2
  await sleep(80);
  term.emit("key", "DOWN"); // 曲目 2(极夜)
  await sleep(80);
  term.emit("key", "DOWN"); // 曲目 3(单曲测试)
  await sleep(80);
  term.emit("key", " "); // 多选 s4
  await sleep(80);
  term.emit("key", "d"); // 下载选中 → s2,s4
  await sleep(150);
  term.emit("key", "UP");
  await sleep(80);
  term.emit("key", "UP"); // 回到曲目 1
  await sleep(80);
  term.emit("key", "ENTER"); // 再次打开专辑 a1
  await sleep(150);
  term.emit("key", "ESCAPE"); // 返回主屏
  await sleep(150);

  // 等封面 fetch + ScreenBufferHD 解码 + blit
  await sleep(1200);

  const ok: string[] = [];
  const bad: string[] = [];
  if (queries.includes("测试")) ok.push("pty 中文查询完整到达");
  else bad.push(`查询词未按预期到达:${JSON.stringify(queries)}`);
  if (openedAlbums.length === 2 && openedAlbums.every((a) => a.cid === "a1")) {
    ok.push("Enter 两次均打开专辑 a1");
  } else {
    bad.push(`专辑打开次数/目标不对:${JSON.stringify(openedAlbums)}`);
  }
  const dl = downloaded[0];
  if (downloaded.length === 1 && dl?.join(",") === "s2,s4") {
    ok.push("D 下载选中 s2,s4(结果顺序)");
  } else {
    bad.push(`下载选中集合不对:${JSON.stringify(downloaded)}`);
  }
  if (exitCalled) ok.push("Esc 触发 onExit");
  else bad.push("Esc 未触发 onExit");
  if (serverHits > 0) ok.push(`封面经本地源获取(${serverHits} 次)`);
  else bad.push("封面从未被请求");

  for (const line of ok) console.log(`CHECK_OK:${line}`);
  for (const line of bad) console.log(`CHECK_BAD:${line}`);
  console.log(`COVER_HITS:${serverHits}`);

  view.destroy();
  server.close();
  term.grabInput(false);
  term.styleReset();
  return bad.length === 0 ? 0 : 2;
}

void main().then((code) => {
  process.stdout.write("SMOKE_DONE\n", () => process.exit(code));
});
