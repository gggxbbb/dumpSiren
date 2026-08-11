/**
 * 无人值守旁路(票 07):--sync 与 --search-json。
 *
 * spec 约定:非 TTY / 管道环境调用旁路行为不变;输出保持英文/机器可读
 * (无人值守输出键名英文),不经过 terminal-kit 交互,也不加载任何终端模块。
 *
 * 两个函数都返回进程退出码(0 成功 / 1 失败),由 cli.ts 落到 process.exitCode;
 * 本模块不 import session/terminal.ts,避免终端模块的进程级清理处理(exit /
 * beforeExit 写转义序列)污染管道输出。
 */
import { createSirenApi } from "../siren/api.js";
import { openStore } from "../store/db.js";
import { defaultDbPath } from "../store/paths.js";
import { runSync } from "../sync/sync.js";

/**
 * 无人值守同步:openStore(defaultDbPath()) + runSync,简单进度行
 * (TTY 下 \r 原地刷新,管道下静默),完成后打印汇总并返回 0;失败打印
 * 原因并返回 1。
 */
export async function runSyncHeadless(): Promise<number> {
  const store = openStore(defaultDbPath());
  const tty = Boolean(process.stdout.isTTY);
  let songsTotal = 0;
  let albumsTotal = 0;
  try {
    await runSync(createSirenApi(), store, (p) => {
      if (p.phase === "songs") songsTotal = p.total;
      else albumsTotal = p.total;
      if (tty) process.stdout.write(`\r${p.phase} ${p.fetched}/${p.total}   `);
    });
    if (tty) process.stdout.write("\n");
    console.log(`sync complete: ${songsTotal} Songs, ${albumsTotal} Albums`);
    return 0;
  } catch (err) {
    if (tty) process.stdout.write("\n");
    console.error(`sync failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    store.close();
  }
}

/**
 * 无人值守搜索:openStore(defaultDbPath()) + store.search → 纯 JSON 输出
 * 后返回 0;异常返回 1。查询缺库(空镜像)时自然得到空数组。
 */
export function runSearchJson(query: string): number {
  const store = openStore(defaultDbPath());
  try {
    const hits = store.search(query, 100);
    console.log(JSON.stringify(hits, null, 2));
    return 0;
  } catch (err) {
    console.error(`search failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    store.close();
  }
}
