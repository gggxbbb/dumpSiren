# 05 — download 命令迁移

**Status:** ready-for-agent

**What to build:** 新建 `src/cli/commands/download.ts`，导出 `runDownload(args: { targets: string[]; yes: boolean; dir: string; force: boolean; lyric: boolean; ffmpeg?: string; scope?: "song" | "album" }, store: Store, ui: UI): Promise<void>`。UI 流程按 spec（全部装饰走 err）：① target 解析错误逐条 `ui.error(msg)`；零命中 → `ui.error("nothing to download")` + exit 1。② `ui.section("Download")` + `ui.muted("N songs selected")` + plan table（CID/TITLE/ARTIST，target err）。③ confirm：`--yes` 跳过；`!ui.caps.prompts` 且无 `--yes` → `ui.error("non-interactive terminal — pass --yes to confirm the plan")` + exit 1；否则 `ui.confirm("Start download?")`，`"no"` 或 `"cancel"` → `ui.cancelled("Download cancelled")` + exit 0。④ 逐首进度：用 ticket 02 的 DownloadEvents——onSongStart 时开 `ui.progress(`Downloading · ${index+1} / ${total}`)` 并显示歌名；onProgress 按 `received/totalBytes` update（totalBytes 为 null 时显示已收 MB，不假装百分比）；onSongDone 收尾该首。⑤ 最终 summary：`✓ Download complete · N songs · <size> · <elapsed>s`；有失败另起 `ui.error("Failed N song(s)")` + exit 1；skipped 计入 muted 行。业务不变：resolveTargets/downloadSongs 调用、coverUrlForStore、ffmpeg 解析、exit code 语义、文件落盘全部原样。**不要改 cli.ts。**

**Blocked by:** 01 — presentation layer 核心; 02 — download 串行化 + 字节级事件 hook

- [ ] plan 预览：section + 计数 + table 顺序正确，全部在 err；confirm 为 clack 风格而非 readline
- [ ] 三条 confirm 分支：yes 执行 / no 或 cancel → `○ Download cancelled` exit 0 / 非交互无 `--yes` → 明确 error exit 1
- [ ] 进度条每首单条、无多行狂刷；总量未知时显示字节数不显示假百分比；非交互模式无动画
- [ ] 最终 summary 含 songs 数/总大小/耗时；失败计数与 exit code 1 语义与现状一致
- [ ] 测试：mock HTTP + temp dir + 内存 stream，覆盖 plan 预览、cancel 路径、成功 summary、部分失败、非交互拒绝（semantic 断言）
- [ ] `pnpm typecheck` 通过
