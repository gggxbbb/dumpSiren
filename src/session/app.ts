/**
 * 会话入口 / 主循环 / 视图路由(票 02)。
 *
 * 流程:enterSession(01)→ 主屏 → 子视图(Esc 逐级返回)→ 退出(Ctrl-C 立即,
 * 主屏 Esc / 操作栏 Q 经确认)。terminal-kit 事件驱动:主循环即按键事件泵,
 * runApp 的 Promise 在用户确认退出后 resolve,终端状态由 exitSession 还原。
 *
 * 视图路由表(子视图本票只留占位,注释标注归属票):
 * - main     主屏(本票,views/main.ts)
 * - search   搜索视图 —— 05 落位,当前为「未实现」提示屏
 * - download 批量下载 —— 06 落位,当前为「未实现」提示屏
 * - progress 下载进度面板 —— 06 落位(经下载流程进入),当前为「未实现」提示屏
 * - serve    启动网页控制台 —— 07 落位,当前为「未实现」提示屏
 */
import type { SirenApi, Store } from "../types.js";
import { createSirenApi } from "../siren/api.js";
import { term, enterSession, exitSession, onExitCleanup } from "./terminal.js";
import { createMainScreen, textWidth } from "./views/main.js";
import { STRINGS } from "./strings.js";

type ViewId = "main" | "search" | "download" | "progress" | "serve";

/** 子视图标题(未实现提示屏用)。 */
const VIEW_TITLES: Record<Exclude<ViewId, "main">, string> = {
  search: STRINGS.app.views.search,
  download: STRINGS.app.views.download,
  progress: STRINGS.download.progressTitle,
  serve: STRINGS.actionBar.serve,
};

/**
 * 进入全交互式会话。store 为调用方持有的库;api 默认用线上 SIREN API,
 * 冒烟/测试可注入假实现(冻结契约为 runApp(store),第二参可选)。
 * 退出(含 Ctrl-C)后还原终端并 resolve。
 *
 * 调用方注意:runApp resolve 后必须自行收尾并显式 `process.exit(0)`。
 * 若让事件循环自然排空,terminal-kit 注册的 beforeExit 清理会向 stdout
 * 写转义序列,在 pty/管道上触发 write EPIPE 崩溃(exit 1,已在冒烟中复现)。
 */
export async function runApp(store: Store, api: SirenApi = createSirenApi()): Promise<void> {
  enterSession();

  let view: ViewId = "main";
  let resolveQuit: (() => void) | null = null;
  const quitPromise = new Promise<void>((resolve) => {
    resolveQuit = resolve;
  });

  const main = createMainScreen({
    store,
    api,
    isActive: () => view === "main",
    routes: {
      openSearch: () => showPlaceholder("search"),
      openBatchDownload: () => showPlaceholder("download"),
      openProgressPanel: () => showPlaceholder("progress"),
      openServe: () => showPlaceholder("serve"),
      quit: quitApp,
    },
  });

  function quitApp(): void {
    exitSession();
    resolveQuit?.();
  }

  function showPlaceholder(next: Exclude<ViewId, "main">): void {
    view = next;
    renderPlaceholder(next);
  }

  /** 未落位子视图的提示屏:标题居中 + 返回提示。 */
  function renderPlaceholder(current: Exclude<ViewId, "main">): void {
    term.clear();
    const line1 = STRINGS.main.notImplemented(VIEW_TITLES[current]);
    const line2 = STRINGS.main.backHint;
    const midY = Math.max(3, Math.floor(term.height / 2));
    term.moveTo(Math.max(1, Math.floor((term.width - textWidth(line1)) / 2) + 1), midY - 1)(
      `^+^W${line1}`,
    );
    term.moveTo(Math.max(1, Math.floor((term.width - textWidth(line2)) / 2) + 1), midY + 1)(
      `^K${line2}`,
    );
  }

  function onKey(key: string): void {
    if (key === "CTRL_C") {
      // 任意视图立即干净退出(terminal.ts 的 SIGINT/exit 兜底同样生效)
      quitApp();
      return;
    }
    if (view === "main") {
      main.handleKey(key);
      return;
    }
    if (key === "ESCAPE") {
      view = "main";
      main.render();
    }
    // 子视图其余按键由 05/06 落位时接管
  }

  const onResize = (): void => {
    if (view === "main") {
      main.handleResize();
    } else {
      renderPlaceholder(view as Exclude<ViewId, "main">);
    }
  };

  term.on("key", onKey);
  term.on("resize", onResize);
  term.grabInput(true);
  onExitCleanup(() => {
    main.destroy();
    term.off("key", onKey);
    term.off("resize", onResize);
  });

  main.render();
  await quitPromise;
}
