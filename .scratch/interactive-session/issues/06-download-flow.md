# 06 — 下载流程:批量入口 + 确认面板 + 进度面板 + ffmpeg门槛

**Status:** ready-for-agent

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

- [ ] 批量入口:target 输入解析展开,零命中报错
- [ ] 确认面板:专辑分组多选默认全选,可增减
- [ ] 进度面板:总进度+逐曲状态,失败重试循环,自动返回主屏
- [ ] ffmpeg 门槛:发起时确认 + 面板常驻警示条,两条路径都验证
- [ ] 大批量滚动性能;纯逻辑单测;typecheck 绿
