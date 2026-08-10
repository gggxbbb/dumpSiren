# 07 — serve会话动作 + 无人值守旁路 + 整合冒烟

**Status:** ready-for-agent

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

- [ ] serve 会话动作:确认→退出会话→后台起 server→打印 URL
- [ ] --sync / --search-json 旁路工作;非 TTY 无 flag 报错退出码 1
- [ ] 旧命令/flag 移除,入口为最小全局 flag 形态
- [ ] 旧交互残留文件清理(无引用后删除)
- [ ] build+test+typecheck 全绿;grep 残留检查干净;pty 冒烟 + 真终端截图验证
