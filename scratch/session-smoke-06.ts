/**
 * 票 06 冒烟:真实 pty 下驱动 下载流程 全链路
 * (target 输入 → 解析展开 → 确认面板 → ffmpeg 门槛 → 进度面板 → 自动回主屏),
 * 并验证 ffmpeg 门槛双管齐下之「发起时确认」(取消回确认面板、继续进进度面板)。
 *
 * 用法(在 pty 中):
 *   node scratch/session-smoke-06.ts
 *
 * 假 Store(内存)+ 脚本化 fetch(离线、即时返回)→ 下载确定性完成;
 * resolveFfmpeg 注入为恒 undefined → ffmpeg 门槛必然出现。
 *
 * 阶段 1(合成按键):零命中报错 → 修正输入 → 确认面板(SPACE 整组增减)
 *   → 门槛出现 → N 取消回确认 → 再确认 → 门槛 → Y 继续 → 进度面板
 *   → 下载完成自动 onExit → 校验落盘文件数。
 * 阶段 1.5(合成按键):失败重试循环 —— 一首曲首次 HTTP 500 失败 → [R] 重试
 *   → 成功 → 自动返回。
 * 阶段 2(真实 pty 输入,由外部 hub 驱动):打印 READY_FOR_REAL_INPUT 后
 *   等待外部依次输入 "A2"、ENTER、ENTER、y,观察 确认/门槛/进度/完成。
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LibraryRow, NameMatch, SearchHit, Snapshot, Store, StoredAlbum } from "../src/types.js";
import { term } from "../src/session/terminal.js";
import { createDownloadFlow, type DownloadFlowPhase } from "../src/session/views/download.js";

// 冒烟诊断:未捕获异常/未处理拒绝落盘,便于 pty 外查看
process.on("uncaughtException", (err) => {
  console.log(`SMOKE_UNCAUGHT:${err?.stack ?? err}`);
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  console.log(`SMOKE_UNHANDLED_REJECTION:${(err as Error)?.stack ?? err}`);
  process.exit(1);
});

// ---------- 假数据 ----------

const SONGS: LibraryRow[] = [
  {
    cid: "100",
    name: "晨光",
    artists: ["测试歌手"],
    albumCid: "A1",
    albumName: "浮生听风",
    trackNumber: 1,
    sourceUrl: "https://cdn.example.com/audio/s100.wav",
    lyricUrl: "https://cdn.example.com/audio/s100.lrc",
    hasMv: false,
  },
  {
    cid: "101",
    name: "暮色",
    artists: ["测试歌手"],
    albumCid: "A1",
    albumName: "浮生听风",
    trackNumber: 2,
    sourceUrl: "https://cdn.example.com/audio/s101.wav",
    lyricUrl: null,
    hasMv: false,
  },
  {
    cid: "102",
    name: "Lone Star",
    artists: ["测试歌手"],
    albumCid: null,
    albumName: null,
    trackNumber: null,
    sourceUrl: "https://cdn.example.com/audio/s102.wav",
    lyricUrl: null,
    hasMv: false,
  },
  {
    cid: "103",
    name: "夜航",
    artists: ["测试歌手"],
    albumCid: "A2",
    albumName: "星海回响",
    trackNumber: 1,
    sourceUrl: "https://cdn.example.com/audio/s103.wav",
    lyricUrl: null,
    hasMv: false,
  },
];

const ALBUMS: StoredAlbum[] = [
  {
    cid: "A1",
    name: "浮生听风",
    artists: ["测试歌手"],
    coverUrl: "https://cdn.example.com/covers/a1.jpg",
    coverDeUrl: "",
    intro: "",
    belong: "测试",
    tracks: [
      { cid: "100", trackNumber: 1 },
      { cid: "101", trackNumber: 2 },
    ],
  },
  {
    cid: "A2",
    name: "星海回响",
    artists: ["测试歌手"],
    coverUrl: "https://cdn.example.com/covers/a2.jpg",
    coverDeUrl: "",
    intro: "",
    belong: "测试",
    tracks: [{ cid: "103", trackNumber: 1 }],
  },
];

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

const store: Store = {
  replaceAll(_snapshot: Snapshot): void {},
  getSong(cid: string): LibraryRow | null {
    return SONGS.find((s) => s.cid === cid) ?? null;
  },
  getAlbum(cid: string): StoredAlbum | null {
    return ALBUMS.find((a) => a.cid === cid) ?? null;
  },
  search(_query: string, _limit: number): SearchHit[] {
    return [];
  },
  matchNames(options: {
    pattern: string;
    mode: "glob" | "substring";
    scope: "songs" | "albums" | "both";
  }): NameMatch[] {
    const re = options.mode === "glob" ? globToRegExp(options.pattern) : null;
    const lower = options.pattern.toLowerCase();
    const matches = (name: string): boolean =>
      re !== null ? re.test(name) : name.toLowerCase().includes(lower);
    const hits: NameMatch[] = [];
    if (options.scope !== "albums") {
      for (const s of SONGS) if (matches(s.name)) hits.push({ kind: "song", cid: s.cid, name: s.name });
    }
    if (options.scope !== "songs") {
      for (const a of ALBUMS) if (matches(a.name)) hits.push({ kind: "album", cid: a.cid, name: a.name });
    }
    return hits;
  },
  library(_albumCid?: string): LibraryRow[] {
    return SONGS;
  },
  close(): void {},
};

/** 脚本化 fetch:一切请求即时返回小体积体(离线、确定性);failOnceUrl 命中一次返回 500。 */
let failOnceUrl: string | null = null;
const fetchImpl: typeof fetch = async (input: string | URL | Request): Promise<Response> => {
  const url = String(input);
  if (url === failOnceUrl) {
    failOnceUrl = null;
    return new Response("boom", { status: 500 });
  }
  if (url.startsWith("https://cdn.example.com/")) {
    return new Response("AUDIO", { status: 200 });
  }
  return new Response("not found", { status: 404 });
};

// ---------- 冒烟主体 ----------

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Observed {
  phases: DownloadFlowPhase[];
  onExit: number;
}

function newFlow(dir: string, observed: Observed) {
  return createDownloadFlow({
    term,
    store,
    dir,
    resolveFfmpegImpl: () => undefined,
    fetchImpl,
    onPhaseChange: (phase) => {
      observed.phases.push(phase);
      console.log(`PHASE:${phase}`);
    },
    onExit: () => {
      observed.onExit += 1;
      console.log("SMOKE_ON_EXIT");
    },
  });
}

/** 当前阶段:未发生任何切换时即初始 input 态。 */
const lastPhase = (observed: Observed): DownloadFlowPhase =>
  observed.phases.length > 0 ? observed.phases[observed.phases.length - 1]! : "input";

/** 轮询等待最后一个 phase 变为期望值;超时返回 false。 */
async function waitPhase(
  observed: Observed,
  phase: DownloadFlowPhase,
  timeoutMs = 5000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (lastPhase(observed) === phase) return true;
    await sleep(100);
  }
  return lastPhase(observed) === phase;
}

async function main(): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), "dumpsiren-dl-flow-smoke-"));
  term.grabInput(true);

  // ---------- 阶段 1:合成按键驱动全链路 ----------
  const observed: Observed = { phases: [], onExit: 0 };
  const flow = newFlow(dir, observed);
  flow.render();
  flow.focus();
  await sleep(200);
  if (lastPhase(observed) !== "input") {
    console.log("SMOKE_BOOT_FAIL");
    return 2;
  }
  console.log("SMOKE_INPUT_READY");

  // 零命中报错:输入 "zzz" ENTER → 仍停留在 input 态(无任何 phase 切换)
  for (const ch of ["z", "z", "z"]) term.emit("key", ch);
  await sleep(50);
  term.emit("key", "ENTER");
  await sleep(150);
  if (observed.phases.length !== 0) {
    console.log(`SMOKE_ZERO_HIT_FAIL:${observed.phases.join(",")}`);
    return 2;
  }
  console.log("SMOKE_ZERO_HIT_OK");

  // 清空输入,改为 "A1 *"(专辑 CID + 全量 glob)
  term.emit("key", "BACKSPACE");
  term.emit("key", "BACKSPACE");
  term.emit("key", "BACKSPACE");
  for (const ch of ["A", "1", "SPACE", "*"]) term.emit("key", ch);
  await sleep(50);
  term.emit("key", "ENTER");
  await sleep(150);
  if (lastPhase(observed) !== "confirm") {
    console.log("SMOKE_CONFIRM_FAIL");
    return 2;
  }
  console.log("SMOKE_CONFIRM_OK");

  // SPACE 切换第一组(A1)为不选 → ENTER → 仍可确认(剩余 102/103)
  term.emit("key", "SPACE");
  await sleep(50);
  term.emit("key", "ENTER");
  await sleep(150);
  if (lastPhase(observed) !== "gate") {
    console.log("SMOKE_FFMPEG_GATE_MISS");
    return 2;
  }
  console.log("SMOKE_FFMPEG_GATE_SHOWN");

  // N 取消 → 回确认面板
  term.emit("key", "n");
  await sleep(150);
  if (lastPhase(observed) !== "confirm") {
    console.log("SMOKE_GATE_CANCEL_FAIL");
    return 2;
  }
  console.log("SMOKE_GATE_CANCEL_OK");

  // 再确认 → 门槛 → Y 继续 → 进度面板
  term.emit("key", "ENTER");
  await sleep(150);
  if (lastPhase(observed) !== "gate") {
    console.log("SMOKE_GATE_SECOND_MISS");
    return 2;
  }
  term.emit("key", "y");
  await sleep(150);
  if (lastPhase(observed) !== "progress") {
    console.log("SMOKE_PROGRESS_MISS");
    return 2;
  }
  console.log("SMOKE_PROGRESS_SHOWN");

  // 等待下载完成 → 自动 onExit(面板 FINISH_DELAY 后回主屏)
  const exitOk = await (async () => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && observed.onExit === 0) await sleep(100);
    return observed.onExit > 0;
  })();
  if (!exitOk) {
    console.log("SMOKE_AUTO_EXIT_MISS");
    return 2;
  }
  console.log("SMOKE_AUTO_EXIT_OK");

  // 校验落盘:应下载 102(singles)+ 103(A2)= 2 个 wav(+ 各 1 个 json sidecar)
  const wavFiles = walkWav(dir);
  console.log(`SMOKE_WAV_FILES:${wavFiles.length}`);
  if (wavFiles.length !== 2) {
    console.log(`SMOKE_FILES_FAIL:${JSON.stringify(wavFiles)}`);
    return 2;
  }
  console.log(`SMOKE_PHASES_1:${observed.phases.join(",")}`);
  flow.destroy();

  // ---------- 阶段 1.5:失败重试循环(合成按键)----------
  // 目标 "A1"(100/101);100 首次下载返回 HTTP 500 → 失败 → [R] 重试 → 成功 → 自动返回
  const observedRetry: Observed = { phases: [], onExit: 0 };
  const flowRetry = newFlow(dir, observedRetry);
  failOnceUrl = "https://cdn.example.com/audio/s100.wav";
  flowRetry.render();
  flowRetry.focus();
  await sleep(150);
  for (const ch of ["A", "1"]) term.emit("key", ch);
  await sleep(50);
  term.emit("key", "ENTER");
  await sleep(150);
  term.emit("key", "ENTER");
  await sleep(150);
  term.emit("key", "y");
  await sleep(600); // 首轮:100 失败(HTTP 500)、101 完成 → 面板进入 idle(有失败)
  term.emit("key", "r"); // 重试失败项 → 重跑 100 → 成功 → 完成 → 自动返回
  const retryExitOk = await (async () => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && observedRetry.onExit === 0) await sleep(100);
    return observedRetry.onExit > 0;
  })();
  if (!retryExitOk) {
    console.log("SMOKE_RETRY_MISS");
    return 2;
  }
  console.log(`SMOKE_RETRY_OK:${observedRetry.phases.join(",")}`);
  const retryWav = walkWav(dir);
  console.log(`SMOKE_RETRY_WAV_FILES:${retryWav.length}`);
  if (retryWav.length !== 4) {
    console.log(`SMOKE_RETRY_FILES_FAIL:${JSON.stringify(retryWav)}`);
    return 2;
  }
  flowRetry.destroy();

  // ---------- 阶段 2:真实 pty 输入(hub 驱动)----------
  const observed2: Observed = { phases: [], onExit: 0 };
  const flow2 = newFlow(dir, observed2);
  flow2.render();
  flow2.focus();
  await sleep(200);
  if (lastPhase(observed2) !== "input") {
    console.log("SMOKE_REAL_BOOT_FAIL");
    return 2;
  }
  console.log("READY_FOR_REAL_INPUT");
  const realDeadline = Date.now() + 30000;
  let realState = "input";
  while (Date.now() < realDeadline) {
    const current = lastPhase(observed2);
    if (current !== realState) {
      realState = current ?? "input";
      console.log(`SMOKE_REAL_PHASE:${realState}`);
    }
    if (observed2.onExit > 0) break;
    await sleep(100);
  }
  if (observed2.onExit === 0) {
    console.log("SMOKE_REAL_TIMEOUT");
    flow2.destroy();
    rmSync(dir, { recursive: true, force: true });
    term.grabInput(false);
    term.styleReset();
    return 2;
  }
  console.log(`SMOKE_REAL_DONE:${observed2.phases.join(",")}`);
  flow2.destroy();

  rmSync(dir, { recursive: true, force: true });
  term.grabInput(false);
  term.styleReset();
  console.log("SMOKE_DONE");
  return 0;
}

/** 递归收集目录下全部 .wav 文件(相对路径)。 */
function walkWav(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".wav")) out.push(full);
    }
  };
  walk(dir);
  return out;
}

void main().then((code) => process.exit(code));
