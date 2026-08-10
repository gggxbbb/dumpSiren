/**
 * 内核复用签名核对(只读):以编译期类型断言的方式,把 spec 冻结契约与
 * src/types.ts 实际导出对齐。任何一侧签名漂移都会使 typecheck 失败。
 * 本文件不调用任何内核函数,运行期无副作用(仅赋值引用)。
 */
import type { Hono } from "hono";
import {
  downloadSongs,
  type DownloadOptions,
  type DownloadResult,
} from "../download/downloader.js";
import { resolveTargets, type ResolvedPlan } from "../download/resolve.js";
import { buildServer, type ServerDeps } from "../server/server.js";
import { runSync } from "../sync/sync.js";
import type {
  LibraryRow,
  SearchHit,
  SirenApi,
  Store,
  SyncProgress,
} from "../types.js";

/** spec:runSync(api, store, onProgress) */
const _checkRunSync: (
  api: SirenApi,
  store: Store,
  onProgress?: (progress: SyncProgress) => void,
) => Promise<void> = runSync;

/** spec:store.search(q, limit) */
const _checkStoreSearch: (query: string, limit: number) => SearchHit[] =
  (null as unknown as Store).search;

/** spec:resolveTargets(store, targets, {scope}) */
const _checkResolveTargets: (
  store: Store,
  targets: readonly string[],
  opts?: { scope?: "both" | "songs" | "albums" },
) => ResolvedPlan = resolveTargets;

/** spec:downloadSongs(songs, opts) 含 onSongEvent */
const _checkDownloadSongs: (
  songs: readonly LibraryRow[],
  opts: DownloadOptions,
) => Promise<DownloadResult[]> = downloadSongs;

/** spec:buildServer(...) */
const _checkBuildServer: (deps: ServerDeps) => { app: Hono } = buildServer;

// 保持引用存活(防止被误判为死代码而删除,删掉会失去签名守护)
void _checkRunSync;
void _checkStoreSearch;
void _checkResolveTargets;
void _checkDownloadSongs;
void _checkBuildServer;
