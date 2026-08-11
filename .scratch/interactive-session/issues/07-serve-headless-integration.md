# 07 — serve会话动作 + 无人值守旁路 + 整合冒烟

**Status:** done

**What to build:** 收尾票,spec:`.scratch/interactive-session/spec.md` 的"入口与旁路"“网页控制台”节。

1. **serve 会话动作**:操作栏「启动网页控制台」→ 确认 → 退出会话并后台启动 server(复用 buildServer),打印 URL(http://127.0.0.1:7878)。
2. **无人值守旁路** `src/session/headless.ts`:
   - `dumpsiren --sync`:无人值守同步,完成退出;非 TTY 环境行为不变。
   - `dumpsiren --search-json "query"`:纯 JSON 输出搜索结果后退出。
   - 无 flag 的非 TTY 调用 → 报错"需要交互式终端"退出码 1。
   - 旧命令(serve/sync/search/download/dump)全部移除,commander 换成最小 flag 解析(或保留 commander 只挂两个全局 flag——实现自选,但要符合 spec 的全局 flag 形态)。
3. **整合验证**:
   - `pnpm build` + `pnpm test` + `pnpm typecheck` 全绿(现有 177 测试保持绿)。
   - `grep` 残留检查:无 @clack/prompts / sixel / 自研 escape 序列 / renderCoverImage / detectRenderer 残留。
   - pty 冒烟(hub pty):主屏渲染+操作栏、搜索视图、批量下载确认面板、进度面板、ffmpeg 门槛确认;真终端(Windows Terminal)截图验证网格/封面渲染。
   - 清理旧交互残留文件(src/interactive.ts、terminal-image.ts、search/grouped-render.ts、download/interactive-plan.ts 等,确认无引用后删除)。

**Blocked by:** 06 — 下载流程

- [x] serve 会话动作:确认→退出会话→后台起 server→打印 URL
- [x] --sync / --search-json 旁路工作;非 TTY 无 flag 报错退出码 1
- [x] 旧命令/flag 移除,入口为最小全局 flag 形态
- [x] 旧交互残留文件清理(无引用后删除)
- [x] build+test+typecheck 全绿;grep 残留检查干净;pty 冒烟 + 真终端截图验证

## Comments

2026-08-11 落地(分支 feat/interactive-redesign,在 c7247da 之上):

- **入口重写** src/cli.ts:commander 移除,node:util parseArgs 最小 flag(sync / search-json / help);未知 flag、positional(旧子命令)、flag 冲突 → 打印用法退出 1;无 flag 非 TTY → 「需要交互式终端」退出 1;交互路径动态 import session/app.js(避免无人值守路径加载 terminal-kit 的进程级 exit/beforeExit 清理污染管道输出),runApp resolve 后显式 process.exit(0)(EPIPE 坑)。
- **headless.ts**:--sync(openStore + runSync + TTY 下 \r 进度行,退出码 0/1)、--search-json(store.search → 纯 JSON,退出 0);输出英文/机器可读。
- **serve 会话动作**:main.ts [W] → 居中确认框(confirm.serve*)→ app.launchServe():exitSession(还原终端)→ buildServer + @hono/node-server serve(127.0.0.1:7878,server.on("error") EADDRINUSE → 中文报错退出 1)→ 打印中文 URL + ffmpeg 提示 → server 持事件循环存活;SIGINT 关 server + store 退出。
- **视图接线**:app.ts 路由表 main/search/download/progress;[F] → createSearchView(Enter → 主屏 + 详情联动,cid:null 散曲映射为 "";D → 全屏进度面板;Esc → 主屏);[D] → createDownloadFlow(Esc/完成 → 主屏);网格 onSelect → 右栏 createDetailPanel(按 computeMainLayout 右栏内区定位,resize 重建);详情「下载选中」→ createProgressPanel 全屏;resize 120ms 防抖重建组件。
- **Esc 仲裁修复**:全局 onKey 只消费 Ctrl-C 与主屏操作栏;子视图 Esc 由组件自身 onExit 处理(全局让位);主屏 Esc 统一走网格 onExit → main.requestEscape()(取消确认 → 取消同步显示 → 退出确认),main.handleKey 不再处理 Esc;详情打开时网格静态化(destroy 后 render 仍展示、按键失效),详情 Esc 关面板;确认态组件按键经 isConfirming() 让位。单次 Esc 单次动作,已在冒烟逐路径验证。
- **清理**:删除 src/interactive.ts / terminal-image.ts / search/grouped-render.ts / search/search.ts(formatSearchTable)/ download/interactive-plan.ts 及对应测试(terminal-image / interactive / interactive-plan / grouped-render;search.test.ts 移除 formatSearchTable 块);package.json 移除 commander、@clack/prompts、sixel、sharp 依赖(lockfile 同步);grep 全库无残留。
- **验证**:build + typecheck 绿;测试 186 绿(261 − 75 残留清理);pty 冒烟 scratch/session-smoke-07.ts 六路径全过(主屏+封面、中文搜索、批量下载取消、详情下载+自动回主屏、serve HTTP 200、退出确认;另有 --quit-only 验证 Esc→y 干净退出);--sync 真网全量同步 898 Songs/291 Albums 退出 0;--search-json 有效 JSON 退出 0;非 TTY 无 flag 退出 1。
