# 01 — 下载进度钩子(onBytes / onSongEvent)

**Status:** done

**实现备注(416 分支选择):** 416(part 已完整,Range 越过 EOF)选择**发一次完整值** `onBytes(partSize, control.size ?? partSize)`,让观察者进度收满 100%;同样语义提前 return 的 crash-landed complete 分支也发一次 `onBytes(partSize, control.size)`。无钩子时无任何额外计算。

**What to build:** 给下载管线加观测钩子,契约冻结在 `.scratch/clack-interactive/spec.md` 的"冻结契约"节:

1. `src/download/part.ts` 的 `downloadToPart` 增加第 4 个可选参数 `onBytes?: (received: number, total: number | null) => void`。`streamBody` 同步接收并在每个 chunk 写入后回调。`received` 是**文件当前总字节数**(resume/append 模式从既有 partSize 起算,保证百分比正确);`total` 来自 Content-Length 或 Content-Range 总量,缺失为 `null`。206/416/200-fallback 各分支的 received 起点都必须正确。
2. `src/download/downloader.ts` 的 `DownloadOptions` 增加 `onSongEvent?: (event: SongEvent) => void`,`SongEvent` 类型按 spec 导出。事件流:每首歌 `phase:"download"` 开始 → 下载中若干 `progress` → FLAC 路径进入 ffmpeg 前 `phase:"convert"` → 成功 `phase:"done"` / 失败 `phase:"failed"`(带 `error`)。`downloadOneFlac` / `downloadOneWav` 两条路径都要发。skip(文件已存在)只发 `done`,不发 download/progress。
3. **不传钩子的现有调用方(server、CLI 非 TTY)行为与开销零变化**——所有钩子调用点判空。

**Blocked by:** 无

- [x] `downloadToPart` 第 4 参数 onBytes,四种响应分支(200 fresh / 206 resume / 416 complete / 200-ignore-range)received 起点正确
- [x] `DownloadOptions.onSongEvent` + `SongEvent` 导出,phase 序列完整(download → [convert] → done/failed)
- [x] 不传钩子时无任何行为变化(现有 downloader 测试全绿)
- [x] 新测试:假 fetch 断言 onBytes 累计序列与 total;phase 事件序列(含失败路径 error 字段);只跑本测试文件 + typecheck
