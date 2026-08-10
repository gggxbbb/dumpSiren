/**
 * 票 02 冒烟脚本:真实 pty 下跑 runApp,观察主屏布局/状态条/操作栏/同步进度/
 * 退出确认(由外部 pty 驱动按键,hub pty + hub send)。
 *
 * 用法:
 *   node scratch/session-smoke-02.ts --fresh   # 首次:空库,观察「尚未同步」
 *   node scratch/session-smoke-02.ts           # 复跑:复用上次同步的库,观察已有统计
 *
 * 假 API:确定性、离线,每个详情请求 ~250ms,让同步进度可见。
 */
import { rmSync, writeFileSync } from "node:fs";
import { openStore } from "../src/store/db.js";
import type {
  AlbumDetail,
  AlbumSummary,
  SirenApi,
  SongDetail,
  SongSummary,
} from "../src/types.js";
import { runApp } from "../src/session/app.js";
import { STRINGS } from "../src/session/strings.js";

// 冒烟诊断:把未捕获异常/未处理拒绝写入文件,便于 pty 外查看
process.on("uncaughtException", (err) => {
  writeFileSync("scratch/smoke02-error.log", `uncaughtException: ${err?.stack ?? err}`);
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  writeFileSync("scratch/smoke02-error.log", `unhandledRejection: ${(err as Error)?.stack ?? err}`);
  process.exit(1);
});

const DB_PATH = new URL("./smoke02.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

const ALBUMS: AlbumSummary[] = [
  { cid: "album-a", name: "浮生听风", coverUrl: "https://example.invalid/a.jpg", artists: ["测试歌手"] },
  { cid: "album-b", name: "星海回响", coverUrl: "https://example.invalid/b.jpg", artists: ["测试歌手"] },
];

const SONGS: SongSummary[] = [
  { cid: "song-1", name: "晨光", albumCid: "album-a", artists: ["测试歌手"] },
  { cid: "song-2", name: "暮色", albumCid: "album-a", artists: ["测试歌手"] },
  { cid: "song-3", name: "极夜", albumCid: "album-b", artists: ["测试歌手"] },
];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function fakeApi(): SirenApi {
  return {
    async listSongs(): Promise<SongSummary[]> {
      await sleep(100);
      return SONGS;
    },
    async listAlbums(): Promise<AlbumSummary[]> {
      await sleep(100);
      return ALBUMS;
    },
    async getSong(cid: string): Promise<SongDetail> {
      await sleep(1200);
      const song = SONGS.find((s) => s.cid === cid);
      if (song === undefined) throw new Error(`unknown song ${cid}`);
      return { ...song, sourceUrl: null, lyricUrl: null, mvUrl: null, mvCoverUrl: null };
    },
    async getAlbumDetail(cid: string): Promise<AlbumDetail> {
      await sleep(1200);
      const album = ALBUMS.find((a) => a.cid === cid);
      if (album === undefined) throw new Error(`unknown album ${cid}`);
      return {
        ...album,
        intro: "测试专辑简介",
        belong: "测试",
        coverDeUrl: album.coverUrl,
        songs: SONGS.filter((s) => s.albumCid === cid).map((s, i) => ({
          cid: s.cid,
          name: s.name,
          artists: s.artists,
        })),
      };
    },
  };
}

if (process.argv.includes("--fresh")) {
  rmSync(DB_PATH, { force: true });
}

const store = openStore(DB_PATH);
try {
  await runApp(store, fakeApi());
  console.log(STRINGS.exit.bye);
} finally {
  store.close();
}
// 会话退出后必须显式退出进程:若让事件循环自然排空,terminal-kit 的
// beforeExit 清理会向 stdout 写转义序列,在 pty 上触发 EPIPE 崩溃(exit 1)。
// console.log 是异步写,直接 process.exit 会截断 bye 输出 → 用回调等 flush。
process.stdout.write(`${STRINGS.exit.bye}\n`, () => process.exit(0));
