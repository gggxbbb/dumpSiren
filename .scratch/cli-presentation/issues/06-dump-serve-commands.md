# 06 — dump / serve 命令迁移

**Status:** done

**What to build:** 新建 `src/cli/commands/dump.ts` 与 `src/cli/commands/serve.ts`。**dump**：`runDump(args: { format: string; out?: string; album?: string }, store: Store, ui: UI): Promise<void>`——格式非法 → `ui.error` + exit 1；输出到 stdout 用 `ui.result`（纯净，机器可消费）；`--out` 写文件后 `ui.success("Wrote <path>")`。渲染逻辑继续用 `dumpLibrary`，不动。**serve**：`runServe(args: { port: string; host: string; dir: string; ffmpeg?: string }, store: Store, ui: UI): void`——`--port` 非法 / ffmpeg 解析失败走 `ui.error` + exit 1；启动成功 `ui.success("dumpsiren console listening at http://<host>:<port>")` + ffmpeg 状态 `ui.muted(...)`（`FLAC conversion enabled via <path>` 或 `ffmpeg not found — downloads fall back to wav + sidecars`）；SIGINT 优雅关闭逻辑原样保留。两者业务行为、exit code 完全不变。**不要改 cli.ts。**

**Blocked by:** 01 — presentation layer 核心

- [x] dump stdout 输出与迁移前逐字节一致（json/csv/xml 三格式），无装饰污染
- [x] dump `--out` 成功后有 success 行（err）；格式非法 error + exit 1
- [x] serve 启动两行（listening + ffmpeg 状态）语义与现状一致，走 ui
- [x] serve 的 SIGINT 关闭、store.close、端口/ffmpeg 校验行为不变
- [x] 测试：沿用现有 dump/server 测试风格，semantic 断言 dump 纯净输出与错误路径
- [x] `pnpm typecheck` 通过（scoped 全绿；全量仅存 cli.ts→search.js 待装配重接线，属 Main/SearchCmd 在途工作，已通报）
