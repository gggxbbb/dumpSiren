# 02 — download 串行化 + 字节级事件 hook

**Status:** ready-for-agent

**What to build:** 按 spec 冻结的 DownloadEvents 契约改造下载层（纯业务适配，不涉及任何 UI）：① `downloadSongs` 移除并发池——`pooled()` 调用改为顺序 `for` 循环，`DEFAULT_CONCURRENCY`/`concurrency` 选项删除（clean cutover，server 单首调用不受影响）；`lib/pooled.ts` 保留（sync 在用）。② `DownloadOptions` 追加 `events?: DownloadEvents`（`onSongStart(song, index, total)` / `onProgress(song, received, totalBytes)` / `onSongDone(result, index, total)`，全部可选，缺省 no-op）。③ 字节计数穿到 `part.ts`：`downloadToPart` 增加可选 `onBytes(received)` 回调，流式写入时按块累加汇报（resume 场景从已收字节起报，`received` 始终是"该文件已落盘总字节"的单调递增口径）；`totalBytes` 取自 Content-Length/Content-Range，未知为 null。flac 转换阶段（等 ffmpeg）不假装进度——无字节事件。④ 每首开始/结束（含 skipped/failed）触发 onSongStart/onSongDone。**现有全部 downloader 测试不得修改地通过**（resume、pipeline、resolve、downloader 四个测试文件）。

**Blocked by:** 无

- [ ] `downloadSongs` 顺序执行，源码中 download 路径不再 import `pooled`；`concurrency` 选项从 DownloadOptions 删除，全仓无残留引用
- [ ] `sync.ts` 的 `pooled` 用法原样保留，sync 行为不变
- [ ] events 三个回调的触发顺序：onSongStart → onProgress×N → onSongDone；skipped/failed 也触发 onSongDone
- [ ] onProgress 的 `received` 单调递增、resume 时从 part 已收字节起步、`totalBytes` 未知时为 null
- [ ] 新增测试：mock HTTP + temp dir 下断言事件序列与参数（含 resume 起点、无 Content-Length 的 null total）
- [ ] 现有 tests/download/ 四个测试文件零修改通过
- [ ] `pnpm typecheck` 通过
