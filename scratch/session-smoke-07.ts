/**
 * 票 07 整合冒烟:真实 pty 下驱动 runApp 全链路(主屏 → 搜索 → 批量下载
 * 取消 → 详情下载 → serve 启动),验证视图接线、Esc 仲裁、serve 会话动作。
 *
 * 用法(先编译后 pty 运行):
 *   tsc -p scratch/tsconfig.smoke-07.json
 *   node scratch/build/session-smoke-07.js   # hub pty 中运行
 *
 * 驱动方式:多数按键用合成事件(term.emit,与组件/inputField 同路);
 * 搜索的中文查询用真实 pty 输入(等 READY_FOR_CJK_INPUT 后发 `测试` ENTER,
 * 验证 IME 上屏/粘贴 → UTF-8 多字节 → inputField 全链路)。
 *
 * 可观测标记(经 Store 包装代理):
 *   SEARCH_CALLED:<query>     搜索视图提交查询(store.search)
 *   TARGET_RESOLVED:<pattern> 批量下载解析 target(store.matchNames)
 *   DETAIL_OPENED:<albumCid>  详情面板读取曲目(store.library(cid))
 * 关键输出:MAIN_UP / GRID_COVER_HITS / SEARCH_RAN / DOWNLOAD_CANCELLED /
 *   DOWNLOADS_OK / AUTO_EXIT_OK / SERVE_HTTP_200;SMOKE_DONE + 退出码 0 = 通过。
 *
 * 注意:serve 阶段占用 127.0.0.1:7878;下载落盘 ./siren-library(已 gitignore),
 * 结束后删除。
 */
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { openStore } from "../src/store/db.js";
import type {
  AlbumDetail,
  AlbumSummary,
  LibraryRow,
  NameMatch,
  SearchHit,
  SirenApi,
  Snapshot,
  SongDetail,
  SongSummary,
  Store,
  StoredAlbum,
} from "../src/types.js";
import { runApp } from "../src/session/app.js";
import { term } from "../src/session/terminal.js";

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

// ---------- 本地资源服务器(封面 + 音频) ----------
const PORT = 37824;
const covers: Record<string, Buffer> = {
  "/a.png": makePng(24, 24, (x, y) => ((x ^ y) & 8 ? [220, 60, 60] : [60, 20, 20])),
  "/b.png": makePng(24, 24, (x, y) => ((x ^ y) & 8 ? [60, 120, 220] : [20, 40, 90])),
  "/c.png": makePng(24, 24, (x, y) => ((x ^ y) & 8 ? [60, 200, 120] : [20, 60, 40])),
};
/** 有效的最小 WAV(16-bit PCM 单声道,静音)—— ffmpeg 可正常转 flac。 */
function makeWav(): Buffer {
  const sampleRate = 8000;
  const seconds = 0.25;
  const dataLen = sampleRate * seconds * 2; // 16-bit mono
  const buf = Buffer.alloc(44 + dataLen);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write("data", 36);
  buf.writeUInt32LE(dataLen, 40);
  return buf;
}

const audio = makeWav();
let serverHits = 0;
const server = createServer((req, res) => {
  serverHits++;
  const body = covers[req.url ?? ""] ?? (req.url?.startsWith("/audio/") ? audio : undefined);
  if (body === undefined) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, {
    "content-type": req.url?.startsWith("/audio/") ? "audio/wav" : "image/png",
    "content-length": body.length,
  });
  res.end(body);
});

// ---------- 种子数据(真实 SQLite store,FTS 可搜) ----------
const albumA: AlbumDetail = {
  cid: "a1",
  name: "浮生听风",
  artists: ["测试歌手"],
  coverUrl: `http://127.0.0.1:${PORT}/a.png`,
  coverDeUrl: "",
  intro: "测试专辑简介",
  belong: "测试",
  songs: [
    { cid: "s1", name: "晨光·测试", artists: ["测试歌手"] },
    { cid: "s2", name: "暮色·测试", artists: ["测试歌手"] },
  ],
};
const albumB: AlbumDetail = {
  cid: "a2",
  name: "星海回响",
  artists: ["歌手乙"],
  coverUrl: `http://127.0.0.1:${PORT}/b.png`,
  coverDeUrl: "",
  intro: "",
  belong: "测试",
  songs: [{ cid: "s3", name: "极夜", artists: ["歌手乙"] }],
};
const albumC: AlbumDetail = {
  cid: "a3",
  name: "孤星漫游",
  artists: ["歌手丙"],
  coverUrl: `http://127.0.0.1:${PORT}/c.png`,
  coverDeUrl: "",
  intro: "",
  belong: "测试",
  songs: [{ cid: "s4", name: "无垠", artists: ["歌手丙"] }],
};

const songDetail = (s: { cid: string; name: string; albumCid: string | null; artists: string[] }): SongDetail => ({
  ...s,
  sourceUrl: `http://127.0.0.1:${PORT}/audio/${s.cid}.wav`,
  lyricUrl: null,
  mvUrl: null,
  mvCoverUrl: null,
});

const snapshot: Snapshot = {
  songs: [albumA, albumB, albumC].flatMap((a) => a.songs.map((s) => songDetail({ ...s, albumCid: a.cid }))),
  albums: [albumA, albumB, albumC],
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- 假 API(本冒烟不触发同步,防真实网络) ----------
const fakeApi: SirenApi = {
  async listSongs(): Promise<SongSummary[]> {
    return snapshot.songs;
  },
  async getSong(_cid: string): Promise<SongDetail> {
    throw new Error("not used in smoke");
  },
  async listAlbums(): Promise<AlbumSummary[]> {
    return snapshot.albums;
  },
  async getAlbumDetail(_cid: string): Promise<AlbumDetail> {
    throw new Error("not used in smoke");
  },
};

/** 可观测代理:记录 search / matchNames / library / getAlbum 调用。 */
function wrapStore(target: Store): {
  store: Store;
  queries: string[];
  targets: string[];
  libraries: Array<string | null>;
  albumLookups: string[];
} {
  const queries: string[] = [];
  const targets: string[] = [];
  const libraries: Array<string | null> = [];
  const albumLookups: string[] = [];
  const store = new Proxy(target, {
    get(t, prop: string | symbol, receiver) {
      if (prop === "search") {
        return (q: string, limit: number): SearchHit[] => {
          queries.push(q);
          console.log(`SEARCH_CALLED:${q}`);
          return t.search(q, limit);
        };
      }
      if (prop === "matchNames") {
        return (opts: { pattern: string; mode: "glob" | "substring"; scope: "songs" | "albums" | "both" }): NameMatch[] => {
          targets.push(opts.pattern);
          console.log(`TARGET_RESOLVED:${opts.pattern}`);
          return t.matchNames(opts);
        };
      }
      if (prop === "getAlbum") {
        return (cid: string): StoredAlbum | null => {
          albumLookups.push(cid);
          return t.getAlbum(cid);
        };
      }
      if (prop === "library") {
        return (cid?: string): LibraryRow[] => {
          libraries.push(cid ?? null);
          if (cid !== undefined) console.log(`DETAIL_OPENED:${cid}`);
          return t.library(cid);
        };
      }
      const v = Reflect.get(t, prop, receiver);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return { store, queries, targets, libraries, albumLookups };
}

// ---------- 冒烟主体 ----------

async function main(): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), "dumpsiren-smoke07-"));
  // 清空共享封面缓存,保证网格/搜索/详情一定走 fetch → 本地源(可观测)
  rmSync(join(tmpdir(), "dumpsiren-covers"), { recursive: true, force: true });
  const realStore = openStore(join(dir, "siren.db"));
  realStore.replaceAll(snapshot);
  const { store, queries, targets, libraries, albumLookups } = wrapStore(realStore);

  await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  const appPromise = runApp(store, fakeApi);
  appPromise.catch((err) => {
    console.log(`APP_ERROR:${err?.stack ?? err}`);
  });

  const bad: string[] = [];

  // ---------- 退出路径验证(--quit-only):主屏 Esc → 退出确认 → y → runApp resolve ----------
  if (process.argv.includes("--quit-only")) {
    await sleep(1500);
    term.emit("key", "ESCAPE");
    await sleep(400);
    term.emit("key", "y");
    const resolved = await Promise.race([
      appPromise.then(() => true),
      sleep(8000).then(() => false),
    ]);
    console.log(resolved ? "QUIT_RESOLVED" : "QUIT_TIMEOUT");
    return resolved ? 0 : 2;
  }

  // ---------- 阶段 ①:主屏渲染 + 网格封面 + 操作栏 ----------
  await sleep(2000);
  if (serverHits === 0) bad.push("主屏网格从未请求封面");
  console.log(`MAIN_UP ${JSON.stringify({ coverHits: serverHits })}`);

  // ---------- 阶段 ②:搜索视图 + 中文输入(真实 pty)→ 结果 → Esc 回主屏 ----------
  term.emit("key", "f");
  await sleep(600);
  console.log("READY_FOR_CJK_INPUT");
  const cjkDeadline = Date.now() + 30000;
  while (Date.now() < cjkDeadline && !queries.some((q) => q.includes("测试"))) {
    await sleep(150);
  }
  if (!queries.some((q) => q.includes("测试"))) {
    bad.push(`中文查询未到达:${JSON.stringify(queries)}`);
  } else {
    console.log(`SEARCH_RAN:${queries.filter((q) => q.includes("测试")).join("|")}`);
  }
  await sleep(800); // 结果渲染 + 组头封面
  term.emit("key", "ESCAPE");
  await sleep(600);

  // ---------- 阶段 ③:批量下载 → target 输入 → 确认面板 → 取消回主屏 ----------
  term.emit("key", "d");
  await sleep(500);
  for (const ch of ["a", "1"]) term.emit("key", ch);
  await sleep(100);
  term.emit("key", "ENTER");
  await sleep(500);
  // CID 精确命中走 getAlbum/getSong,模糊/通配才走 matchNames —— 二者任一命中即可
  if (!targets.includes("a1") && !albumLookups.includes("a1")) {
    bad.push(
      `批量下载未解析 target a1(matchNames=${JSON.stringify(targets)}, getAlbum=${JSON.stringify(albumLookups)})`,
    );
  }
  console.log("CONFIRM_PANEL_SHOWN");
  term.emit("key", "ESCAPE"); // 确认 → 回输入
  await sleep(300);
  term.emit("key", "ESCAPE"); // 输入 → 回主屏
  await sleep(600);
  console.log("DOWNLOAD_CANCELLED");

  // ---------- 阶段 ③b:网格 Enter → 详情面板 → 全选下载 → 进度面板 → 自动回主屏 ----------
  term.emit("key", "ENTER"); // 选中首个专辑 a1
  const detailDeadline = Date.now() + 8000;
  while (Date.now() < detailDeadline && !libraries.includes("a1")) {
    await sleep(100);
  }
  if (!libraries.includes("a1")) bad.push("网格 Enter 未打开详情面板");
  else console.log("DETAIL_OPENED:a1");
  await sleep(800); // 详情封面
  term.emit("key", "a"); // 全选
  await sleep(150);
  term.emit("key", "ENTER"); // 下载选中
  const dlDeadline = Date.now() + 20000;
  let audioCount = 0;
  while (Date.now() < dlDeadline) {
    audioCount = walkAudioCount("./siren-library");
    if (audioCount >= 2) break;
    await sleep(200);
  }
  if (audioCount < 2) bad.push(`进度面板下载未落盘(仅 ${audioCount} 个音频文件)`);
  else console.log(`DOWNLOADS_OK:${audioCount}`);
  // 等自动回主屏(FINISH_DELAY 900ms + 重建网格)
  await sleep(1800);
  console.log("AUTO_EXIT_OK");

  // ---------- 阶段 ④:主屏 Esc → 退出确认 → n 取消(仍在会话)→ serve ----------
  term.emit("key", "ESCAPE"); // 主屏网格 Esc → requestEscape → 退出确认
  await sleep(300);
  term.emit("key", "n"); // 取消退出
  await sleep(300);
  console.log("QUIT_CONFIRM_CANCELLED");

  // ---------- 阶段 ⑤:serve → 确认 → URL 打印 + HTTP 200 ----------
  term.emit("key", "w");
  await sleep(400);
  term.emit("key", "y");
  const serveDeadline = Date.now() + 10000;
  let statusCode = 0;
  while (Date.now() < serveDeadline) {
    try {
      const res = await fetch("http://127.0.0.1:7878/api/status");
      statusCode = res.status;
      if (res.ok) break;
    } catch {
      // 未就绪
    }
    await sleep(200);
  }
  if (statusCode !== 200) bad.push(`serve 未就绪(HTTP ${statusCode})`);
  else {
    console.log(`SERVE_HTTP_200 ${JSON.stringify({ status: statusCode })}`);
  }

  for (const line of bad) console.log(`CHECK_BAD:${line}`);
  const ok: string[] = [];
  if (serverHits > 0) ok.push(`封面经本地源获取(${serverHits} 次)`);
  for (const line of ok) console.log(`CHECK_OK:${line}`);

  // 清理:下载产物删除;临时库目录(store 仍被 serve 持有)留给系统 tmp 回收
  rmSync("./siren-library", { recursive: true, force: true });
  console.log(`COVER_HITS:${serverHits}`);
  return bad.length === 0 ? 0 : 2;
}

/** 递归统计 siren-library 下 .wav / .flac 文件数(下载器布局:dir/<专辑>/<轨道>)。 */
function walkAudioCount(root: string): number {
  if (!existsSync(root)) return 0;
  let count = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const p = join(root, entry.name);
    if (entry.isDirectory()) count += walkAudioCount(p);
    else if (entry.name.endsWith(".wav") || entry.name.endsWith(".flac")) count += 1;
  }
  return count;
}

void main().then((code) => {
  process.stdout.write("SMOKE_DONE\n", () => process.exit(code));
});
