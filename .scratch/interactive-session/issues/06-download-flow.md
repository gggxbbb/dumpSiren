# 06 — 下载流程:批量入口 + 确认面板 + 进度面板 + ffmpeg门槛

**Status:** done

**What to build:** 下载全流程(会话内),spec:`.scratch/interactive-session/spec.md` 的"下载"节。

1. `src/session/views/download.ts`:
   - **批量入口**(操作栏「批量下载」):text 输入 apt 风格 target(CID / glob `*?` / 模糊,可多个,空格/逗号分隔)→ resolveTargets 解析展开。
   - **确认面板**:专辑分组多选(默认全选,可增减,含零命中报错),确认后进入下载。
2. `src/session/components/progress-panel.ts`:
   - 全屏进度面板:总进度条(terminal-kit progressBar)+ 逐曲列表(下载中 x% / 封装中 / 完成 / 失败+原因,onSongEvent 驱动)。
   - 底部操作:重试失败项(循环至无失败或放弃)/ 取消剩余 / 返回主屏。
   - 大批量(几十上百首)滚动处理不刷屏。
   - 下载完自动回主屏并刷新曲目状态。
3. **ffmpeg 门槛双管齐下**:下载动作发起时(详情面板/批量入口)弹确认「无 ffmpeg 则元数据无法嵌入音频,产物为 wav+sidecar,继续/取消」;下载面板顶部无 ffmpeg 时常驻警示条。ffmpeg 解析复用现有 resolveFfmpeg。
4. 04 详情面板的「下载选中」也进入本流程的进度面板。
5. 纯逻辑(分组/选择/失败归类/进度状态机)可单测。

**Blocked by:** 04 — 详情面板;05 — 搜索视图;01 — 基础设施

- [x] 批量入口:target 输入解析展开,零命中报错
- [x] 确认面板:专辑分组多选默认全选,可增减
- [x] 进度面板:总进度+逐曲状态,失败重试循环,自动返回主屏
- [x] ffmpeg 门槛:发起时确认 + 面板常驻警示条,两条路径都验证
- [x] 大批量滚动性能;纯逻辑单测;typecheck 绿

**实施记录:** 交付 `src/session/views/download.ts`(createDownloadFlow)、
`src/session/components/progress-panel.ts`(createProgressPanel)、
`src/session/views/download.logic.ts`(纯逻辑)+ `tests/session/download.logic.test.ts`(26 用例全绿)。
strings.ts 只增 15 键(下载流程提示/失败归类);terminal-kit.d.ts 补 ProgressBarOptions.x/y
(runtime 支持、@types 缺失,progressBar 固定坐标用)。pt y 冒烟(`scratch/session-smoke-06.ts`)
全链路通过:零命中中文报错停留输入态 → 确认面板 SPACE 增减 → ffmpeg 门槛出现 → N 取消回确认
→ 再确认 → Y 继续 → 进度面板(警示条/总进度条/逐曲行)→ 下载完成自动 onExit → 落盘 2 wav;
真实 pty 键入 A2/ENTER/ENTER/y 同链路通过。取消剩余语义:内核 downloadSongs 不可中止,
放弃监视、后台收尾(.part 续传),与主屏 sync 取消一致(面板注释说明)。
