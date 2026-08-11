/**
 * 会话入口 / 主循环 / 视图路由(票 07 整合接线)。
 *
 * 流程:enterSession(01)→ 主屏 → 子视图(Esc 逐级返回)→ 退出(Ctrl-C 立即,
 * 主屏 Esc / 操作栏 Q 经确认)。terminal-kit 事件驱动:主循环即按键事件泵,
 * runApp 的 Promise 在用户确认退出后 resolve,终端状态由 exitSession 还原。
 *
 * 视图路由表:
 * - main     主屏(views/main.ts):左栏专辑网格 + 右栏详情面板(网格 Enter
 *            挂详情,详情 Esc 关面板回网格)
 * - search   搜索视图(views/search.ts):输入 → 分组结果;Enter 进详情 /
 *            D 下载选中 / Esc 返回主屏
 * - download 批量下载(views/download.ts):target 输入 → 确认面板 → ffmpeg
 *            门槛 → 进度面板;Esc 逐级返回,完成自动回主屏
 * - progress 下载进度面板(components/progress-panel.ts):详情「下载选中」/
 *            搜索 D 直接发起;完成 / Esc / C 取消剩余 → 回主屏
 * - serve    操作栏 [W]:确认 → 退出会话并后台启动网页控制台(进程存活)
 *
 * 按键仲裁(07):全局 onKey 只处理 Ctrl-C 与主屏操作栏分发;网格/详情/搜索/
 * 下载/进度组件在 focus() 后自带 key 监听,子视图按键(含 Esc → onExit)由
 * 组件自身处理,全局监听完全让位 —— 单次 Esc 只触发一次导航。主屏内 Esc 统一
 * 走网格 onExit → main.requestEscape()(取消确认 / 取消同步显示 / 退出确认);
 * 详情打开时网格退化为静态展示(按键失效),Esc 归详情 → 关面板。
 *
 * 调用方注意:runApp resolve 后必须自行收尾并显式 `process.exit(0)`。
 * 若让事件循环自然排空,terminal-kit 注册的 beforeExit 清理会向 stdout
 * 写转义序列,在 pty/管道上触发 write EPIPE 崩溃(exit 1,已在冒烟中复现)。
 */
import { serve } from "@hono/node-server";
import { resolveFfmpeg } from "../download/ffmpeg.js";
import { buildServer } from "../server/server.js";
import type { LibraryRow, SirenApi, Store } from "../types.js";
import { createSirenApi } from "../siren/api.js";
import { createAlbumGrid, type AlbumGrid } from "./components/grid.js";
import { createDetailPanel, type DetailPanel } from "./components/detail.js";
import { createProgressPanel, type ProgressPanel } from "./components/progress-panel.js";
import { STRINGS } from "./strings.js";
import { term, enterSession, exitSession, onExitCleanup } from "./terminal.js";
import { createDownloadFlow, type DownloadFlow } from "./views/download.js";
import { computeMainLayout, createMainScreen, type MainLayout } from "./views/main.js";
import { createSearchView, type SearchView } from "./views/search.js";

type ViewId = "main" | "search" | "download" | "progress";

/** 下载写入目录(与旧 CLI 默认一致)。 */
const DOWNLOAD_DIR = "./siren-library";
const SERVE_HOST = "127.0.0.1";
const SERVE_PORT = 7878;

/** 网格选中 / 搜索打开详情时传递的专辑形态(组件契约的公共子集)。 */
interface AlbumRef {
  cid: string;
  name: string;
  artists: readonly string[];
  coverUrl: string | null;
}

/**
 * 进入全交互式会话。store 为调用方持有的库;api 默认用线上 SIREN API,
 * 冒烟/测试可注入假实现(冻结契约为 runApp(store),第二参可选)。
 * 退出(含 Ctrl-C)后还原终端并 resolve;serve 路径不 resolve(进程存活)。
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
      openSearch,
      openBatchDownload,
      openServe: launchServe,
      quit: quitApp,
    },
  });

  // ---------- 主屏组件(网格 / 详情)生命周期 ----------

  let grid: AlbumGrid | null = null;
  let detail: DetailPanel | null = null;
  let detailAlbum: AlbumRef | null = null;
  let layout: MainLayout = computeMainLayout(term.width, term.height);

  function gridArea(l: MainLayout): { x: number; y: number; width: number; height: number } {
    return { x: 2, y: l.middleTop + 1, width: l.gridRight - 2, height: l.middleBottom - l.middleTop - 1 };
  }

  function detailArea(l: MainLayout): { x: number; y: number; width: number; height: number } {
    return {
      x: l.detailLeft + 1,
      y: l.middleTop + 1,
      width: l.width - l.detailLeft,
      height: l.middleBottom - l.middleTop - 1,
    };
  }

  /** 新建网格实例(回调对确认态让位,保证单次按键单一动作)。 */
  function createGrid(area = gridArea(layout)): AlbumGrid {
    return createAlbumGrid({
      term,
      store,
      ...area,
      onSelect: (album) => {
        if (main.isConfirming()) return;
        openDetail(album);
      },
      onExit: () => main.requestEscape(),
    });
  }

  /** 挂载可交互网格(回主屏 / 关详情 / 启动)。 */
  function mountInteractiveGrid(): void {
    grid?.destroy();
    grid = createGrid();
    main.mountGrid(grid);
  }

  /** 打开详情:网格静态化(按键失效、渲染保留),详情接管输入。 */
  function openDetail(album: AlbumRef): void {
    detailAlbum = album;
    if (detail === null) {
      // 网格 destroy 后 render() 仍会重建缓冲展示(静态),但按键已失效
      grid?.destroy();
    } else {
      detail.destroy();
    }
    detail = createDetailPanel({
      term,
      store,
      album,
      downloadDir: DOWNLOAD_DIR,
      onDownload: openProgressPanel,
      onExit: closeDetail,
      ...detailArea(layout),
    });
    main.mountDetail(detail);
  }

  /** 关闭详情:回到可交互网格(选中复位到首个专辑)。 */
  function closeDetail(): void {
    if (detail === null) return;
    detail.destroy();
    detail = null;
    detailAlbum = null;
    main.mountDetail(null);
    mountInteractiveGrid();
  }

  /** 卸载主屏组件(进入子视图前)。 */
  function teardownMainComponents(): void {
    main.mountGrid(null);
    main.mountDetail(null);
    grid = null;
    detail = null;
    detailAlbum = null;
  }

  /** resize 后按新布局重建主屏组件(详情打开时网格保持静态)。 */
  function relayoutMain(): void {
    layout = computeMainLayout(term.width, term.height);
    grid?.destroy();
    grid = createGrid();
    if (detail === null || detailAlbum === null) {
      main.mountGrid(grid);
      return;
    }
    // 详情打开:网格仅静态展示(挂载后立即销毁按键监听)
    main.mountGrid(grid);
    grid.destroy();
    detail.destroy();
    detail = createDetailPanel({
      term,
      store,
      album: detailAlbum,
      downloadDir: DOWNLOAD_DIR,
      onDownload: openProgressPanel,
      onExit: closeDetail,
      ...detailArea(layout),
    });
    main.mountDetail(detail);
  }

  // ---------- 子视图(搜索 / 批量下载 / 进度面板) ----------

  let search: SearchView | null = null;
  let downloadFlow: DownloadFlow | null = null;
  let progressPanel: ProgressPanel | null = null;

  function openSearch(): void {
    if (view === "search") return;
    teardownMainComponents();
    view = "search";
    search = createSearchView({
      term,
      store,
      onOpenAlbum: (album) => {
        closeSearch();
        // 散曲(无专辑)的 albumCid 为 null;详情面板以空串表示「无专辑」
        openDetail({ ...album, cid: album.cid ?? "" });
      },
      onDownloadSongs: openProgressPanel,
      onExit: closeSearch,
    });
    search.focus();
    search.render();
  }

  function closeSearch(): void {
    if (search === null) return;
    search.destroy();
    search = null;
    view = "main";
    mountInteractiveGrid();
  }

  function openBatchDownload(): void {
    if (view === "download") return;
    teardownMainComponents();
    view = "download";
    downloadFlow = createDownloadFlow({
      term,
      store,
      dir: DOWNLOAD_DIR,
      onExit: closeDownload,
    });
    downloadFlow.focus();
    downloadFlow.render();
  }

  function closeDownload(): void {
    if (downloadFlow === null) return;
    downloadFlow.destroy();
    downloadFlow = null;
    view = "main";
    mountInteractiveGrid();
  }

  /** 直接下载(详情「下载选中」/ 搜索 D):全屏进度面板,单次运行。 */
  function openProgressPanel(songs: LibraryRow[]): void {
    if (view === "search" && search !== null) {
      search.destroy();
      search = null;
    } else {
      teardownMainComponents();
    }
    view = "progress";
    let ffmpeg: string | undefined;
    try {
      ffmpeg = resolveFfmpeg();
    } catch {
      ffmpeg = undefined;
    }
    progressPanel = createProgressPanel({
      term,
      songs,
      ffmpeg,
      dir: DOWNLOAD_DIR,
      onExit: closeProgressPanel,
    });
    progressPanel.focus();
    progressPanel.start(songs);
  }

  function closeProgressPanel(): void {
    if (progressPanel === null) return;
    progressPanel.destroy();
    progressPanel = null;
    view = "main";
    mountInteractiveGrid();
  }

  // ---------- serve 会话动作 ----------

  /** 操作栏 [W] 确认后:退出会话,后台启动网页控制台,进程存活。 */
  function launchServe(): void {
    // 先还原终端并释放会话监听;store 保持打开供服务使用
    exitSession();
    let ffmpeg: string | undefined;
    try {
      ffmpeg = resolveFfmpeg();
    } catch {
      ffmpeg = undefined;
    }
    const { app } = buildServer({
      store,
      api,
      dir: DOWNLOAD_DIR,
      ...(ffmpeg ? { ffmpeg } : {}),
    });
    const server = serve({ fetch: app.fetch, hostname: SERVE_HOST, port: SERVE_PORT });
    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        console.error(STRINGS.serve.portBusy(SERVE_PORT));
      } else {
        console.error(STRINGS.serve.startFailed(err.message));
      }
      process.exit(1);
    });
    console.log(STRINGS.serve.url(`http://${SERVE_HOST}:${SERVE_PORT}`));
    console.log(ffmpeg === undefined ? STRINGS.serve.noFfmpegNote : STRINGS.serve.ffmpegNote(ffmpeg));
    process.on("SIGINT", () => {
      server.close(() => {
        store.close();
        process.exit(0);
      });
    });
  }

  // ---------- 退出 ----------

  function quitApp(): void {
    exitSession();
    resolveQuit?.();
  }

  // ---------- 全局按键 / resize ----------

  /**
   * 全局按键:只消费 Ctrl-C 与主屏操作栏分发。组件在 focus 后自带 key 监听,
   * 子视图按键(含 Esc → onExit)由组件处理 —— 全局监听让位,单次 Esc 只触发
   * 一次返回。
   */
  function onKey(key: string): void {
    if (key === "CTRL_C") {
      // 任意视图立即干净退出(terminal.ts 的 SIGINT/exit 兜底同样生效)
      quitApp();
      return;
    }
    if (view === "main") {
      main.handleKey(key);
    }
  }

  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  function onResize(): void {
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      if (view === "main") {
        main.handleResize();
        relayoutMain();
      } else if (view === "search") {
        search?.render();
      } else if (view === "download") {
        downloadFlow?.render();
      } else {
        progressPanel?.render();
      }
    }, 120);
  }

  term.on("key", onKey);
  term.on("resize", onResize);
  term.grabInput(true);
  onExitCleanup(() => {
    main.destroy();
    search?.destroy();
    downloadFlow?.destroy();
    progressPanel?.destroy();
    term.off("key", onKey);
    term.off("resize", onResize);
  });

  mountInteractiveGrid();
  await quitPromise;
}
