# 04 — 详情面板:封面大图 + 曲目多选 + 下载

**Status:** done

**完成说明(wave 3,2026-08-11):**

- 产出:`src/session/components/detail.ts`(组件)+ `src/session/components/detail.logic.ts`(纯逻辑)+ `tests/session/detail.logic.test.ts`(22 个单测全绿)+ `tests/session/detail.smoke.ts`(pty 冒烟,退出码 0)。strings.ts 只增 `detail` 组,未动 main.ts/grid.ts/app.ts(接线由 07 统一做)。
- 组件接口:`createDetailPanel({ term, screen?, store, album, downloadDir?, exists?, statusOverrides?, onDownload(songs), onExit(), x?, y?, width?, height?, coverCacheDir? })` → `{ render(), focus(), destroy(), selectedSongs(), updateStatus(overrides) }`。screen 提供时只 blit 进主屏缓冲(合成模式同 grid);keys:UP/DOWN/SPACE/A/N/ENTER/ESCAPE,CTRL_C 不消费。
- 状态注入接口:06 由 downloadSongs 的 onSongEvent 经纯函数 `applySongEvent(overrides, event)` 构建 `DownloadStatusOverrides {downloading: Set, failed: Map}`,再经 `updateStatus()` 注入;优先级 失败 > 下载中 > 已下载 > 未下载。
- 已下载判定复用 `src/download/downloader.ts` 的 `targetPath`,与 downloader 跳过语义一致(wav 或 flac 目标任一存在即已下载);`exists` 可注入以便测试。
- 「下载选中」经 `onDownload(selectedSongs())` 交给调用方(07 接 06 进度面板);本波按依赖只完成接口,downloadSongs 调用在 07 接线。
- 冒烟运行方式:`pnpm exec tsc tests/session/detail.smoke.ts --outDir node_modules/.tmp/detail-smoke --module NodeNext --moduleResolution NodeNext --target ES2022 --lib ES2022 --strict --exactOptionalPropertyTypes --noUncheckedIndexedAccess --noImplicitOverride --noFallthroughCasesInSwitch --verbatimModuleSyntax --skipLibCheck` 后 `node node_modules/.tmp/detail-smoke/tests/session/detail.smoke.js`(pty)。观察记录:COVER_FETCH_HITS:1(封面链路)、STATUS_LINE 四种状态、多选/全选/全不选/下载回调/占位/合成模式均 OK。
- typecheck:本票文件全绿;项目级 `pnpm typecheck` 的当前唯一报错在 06 的 `progress-panel.ts:104`(WIP,已通知 DownloadFlow)。

**What to build:** 主屏右栏详情面板,spec:`.scratch/interactive-session/spec.md` 的"主屏"节。

1. `src/session/components/detail.ts`:
   - 封面大图(terminal-kit drawImage)+ 专辑名/艺术家/简介(截断)。
   - 曲目列表:每行曲目号+歌名+艺术家,可多选(空格切换选中);曲目行显示下载状态(已下载/下载中/失败)——已下载判定复用现有 targetPath/exists 逻辑。
   - 底部:「下载选中 N 首」按钮 + 「全选/全不选」。
2. 下载发起:调 downloadSongs(含 onSongEvent),进入 06 的进度面板(本票只发事件,面板 06 做;本票可先接一个最小占位——不,按依赖,04 只负责把选中曲目交给下载启动函数,06 落地面板)。
3. 数据:Store.getAlbumDetail / 曲目列表。
4. 纯逻辑(多选状态/全选/状态标注)可单测。

**Blocked by:** 03 — 专辑网格

- [x] 详情面板:封面大图 + 专辑信息 + 曲目列表
- [x] 多选交互(空格切换/全选/全不选/选中计数)
- [x] 曲目下载状态标注(已下载/下载中/失败)
- [x] 「下载选中」发起 downloadSongs,onSongEvent 接线(接口就绪:onDownload + applySongEvent + updateStatus;downloadSongs 调用由 07 接线)
- [x] 纯逻辑单测;typecheck 绿(22 单测绿;本票文件 typecheck 全绿)
