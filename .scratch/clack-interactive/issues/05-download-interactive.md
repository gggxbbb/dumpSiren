# 05 — download:groupMultiselect 确认 + tasks 进度 + 重试

**Status:** ready-for-agent

**What to build:** 改造 `download` 命令的 TTY 路径(非 TTY 整段走现版代码,零改动):

1. **ffmpeg 门槛**:action 开头 resolve ffmpeg 后(现版逻辑不变),TTY 且未 `-y` → `ffmpegGate()`,返回 false 即中止;`-y` → `ffmpegWarn()`。
2. **有 target**:现版 `resolveTargets` → 错误打印不变 → 计划确认改为 clack `groupMultiselect`:按 `groupByAlbum` 分组(组 = 专辑,选项 = 歌曲,**默认全选**,label 含 cid/NN/name/artists),用户取消勾选即精修计划;`-y` 跳过直接全量。`cancelOrExit` 处理 Ctrl-C。勾选结果为空 → 打印 "nothing to download" 退出码 1。zero-match 错误信息现版语义保留。
3. **无 target(TTY)**:clack `text` 问搜索词(`cancelOrExit`)→ `store.search` → 零结果提示并退出 → 命中行进同一个 groupMultiselect(默认全选)→ 后续与有参路径汇合。
4. **下载过程**:clack `tasks`,每首歌一项,标题随 `onSongEvent`(01 的钩子)更新:下载中 `name — 42%`(progress,total null 时显示 MB 数)→ `name — converting…`(phase convert)→ ✓ done / ✗ failed。tasks 之外不打逐行日志。
5. **结束总览**:成功/失败计数;失败项逐条列 cid + 原因;有失败时 `confirm` "Retry N failed?" → 对失败子集重跑下载(同一 tasks 渲染),循环直到无失败或用户拒绝。失败 >0 最终退出码 1(现版语义)。
6. `downloadSongs` 调用传入 `onSongEvent`;server.ts 的调用**不传**(契约:零变化)。

**Blocked by:** 01 — 进度钩子;02 — sixel 封面;03 — 交互原语

- [ ] 有参 TTY:groupMultiselect 分组确认(默认全选、可精修、空选择退出码 1);-y 跳过
- [ ] 无参 TTY:text 搜索 → 同一 groupMultiselect → 下载
- [ ] ffmpegGate/-y 时 ffmpegWarn/非 TTY 静默,三个分支位置正确
- [ ] tasks 逐曲状态:百分比 → converting → ✓/✗;onSongEvent 接入
- [ ] 总览 + 失败原因 + 重试循环;失败退出码 1
- [ ] 非 TTY 路径(readline 确认/逐行结果)与现版逐字节一致;现有 download 测试全绿
