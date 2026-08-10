# 04 — 详情面板:封面大图 + 曲目多选 + 下载

**Status:** ready-for-agent

**What to build:** 主屏右栏详情面板,spec:`.scratch/interactive-session/spec.md` 的"主屏"节。

1. `src/session/components/detail.ts`:
   - 封面大图(terminal-kit drawImage)+ 专辑名/艺术家/简介(截断)。
   - 曲目列表:每行曲目号+歌名+艺术家,可多选(空格切换选中);曲目行显示下载状态(已下载/下载中/失败)——已下载判定复用现有 targetPath/exists 逻辑。
   - 底部:「下载选中 N 首」按钮 + 「全选/全不选」。
2. 下载发起:调 downloadSongs(含 onSongEvent),进入 06 的进度面板(本票只发事件,面板 06 做;本票可先接一个最小占位——不,按依赖,04 只负责把选中曲目交给下载启动函数,06 落地面板)。
3. 数据:Store.getAlbumDetail / 曲目列表。
4. 纯逻辑(多选状态/全选/状态标注)可单测。

**Blocked by:** 03 — 专辑网格

- [ ] 详情面板:封面大图 + 专辑信息 + 曲目列表
- [ ] 多选交互(空格切换/全选/全不选/选中计数)
- [ ] 曲目下载状态标注(已下载/下载中/失败)
- [ ] 「下载选中」发起 downloadSongs,onSongEvent 接线
- [ ] 纯逻辑单测;typecheck 绿
