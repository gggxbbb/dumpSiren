#!/usr/bin/env node
/**
 * dumpSiren 入口(票 07):全交互式会话应用 + 最小无人值守旁路。
 *
 * 全局 flag 形态(spec「入口与旁路」):
 *   dumpsiren                  进入交互式会话(需要交互式终端)
 *   dumpsiren --sync           无人值守同步,完成退出(0 成功 / 1 失败)
 *   dumpsiren --search-json "query"   纯 JSON 输出搜索结果后退出
 *
 * 旧命令(serve/sync/search/download/dump)全部作废;flag 解析用 node:util
 * parseArgs(外部 CLI 解析库依赖已移除)。交互路径动态加载会话模块
 * (session/app.ts 会实例化 terminal-kit,其进程级 exit/beforeExit 清理在
 * 管道上写转义序列;无人值守路径不加载它,退出走 process.exitCode + 自然
 * 排空,保证管道输出纯净且不被截断)。
 */
import { parseArgs } from "node:util";
import { openStore } from "./store/db.js";
import { defaultDbPath } from "./store/paths.js";
import { runSyncHeadless, runSearchJson } from "./session/headless.js";
import { STRINGS } from "./session/strings.js";

const USAGE = `dumpsiren — 全交互式音乐库会话

用法:
  dumpsiren                        进入交互式会话(需要交互式终端)
  dumpsiren --sync                 无人值守同步本地镜像后退出
  dumpsiren --search-json "query"  搜索并以 JSON 输出结果后退出
  dumpsiren -h, --help             显示本帮助

选项:
  --sync               全量刷新本地元数据镜像(SIREN → SQLite)
  --search-json <query> 按歌名/歌手/专辑搜索,输出 JSON 后退出
  -h, --help           显示帮助
`;

async function main(): Promise<void> {
  let values: { sync?: boolean; "search-json"?: string; help?: boolean };
  let positionals: string[];
  try {
    const parsed = parseArgs({
      options: {
        sync: { type: "boolean" },
        "search-json": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
      allowPositionals: true,
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch {
    // 未知 flag(parseArgs strict 模式抛出)或非法组合
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (positionals.length > 0) {
    console.error(
      `error: unknown command "${positionals[0]}" — dumpSiren 已改为全交互式会话,不再支持子命令`,
    );
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  if (values.sync && values["search-json"] !== undefined) {
    console.error("error: cannot combine --sync with --search-json");
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  // 无人值守旁路:不加载会话/终端模块,自然排空退出(输出不被截断)。
  if (values.sync) {
    process.exitCode = await runSyncHeadless();
    return;
  }
  if (values["search-json"] !== undefined) {
    process.exitCode = runSearchJson(values["search-json"]);
    return;
  }

  // 无 flag:TTY 门控。非 TTY → 报错「需要交互式终端」退出码 1。
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(STRINGS.error.needTTY);
    console.error(STRINGS.error.needTTYDetail);
    process.exitCode = 1;
    return;
  }

  // 交互路径:动态加载会话模块(terminal-kit 实例化延后到真正进入会话时)。
  const { runApp } = await import("./session/app.js");
  const store = openStore(defaultDbPath());
  await runApp(store);
  // runApp resolve 后必须显式 process.exit(0):若让事件循环自然排空,
  // terminal-kit 的 beforeExit 清理会向 stdout 写转义序列,在 pty/管道上
  // 触发 write EPIPE 崩溃(exit 1,已在冒烟中复现)。
  process.exit(0);
}

void main();
