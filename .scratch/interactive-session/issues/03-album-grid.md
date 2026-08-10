# 03 — 专辑网格组件:ScreenBufferHD 网格 + 封面缩略图

**Status:** ready-for-agent

**What to build:** 主屏左栏专辑网格,spec:`.scratch/interactive-session/spec.md` 的"主屏"节。

1. `src/session/components/grid.ts`:基于 ScreenBufferHD(或 terminal-kit document 模型)的自绘网格组件:
   - 每格:封面缩略图(terminal-kit drawImage,尺寸按格适配,保持宽高比)+ 专辑名(截断)。
   - 方向键浏览:上下左右移动选中格;分页(翻页键/网格底部换页);选中态高亮边框。
   - 输入:空格/回车 → 选中专辑(交给 04 详情面板);Esc → 返回上级。
   - 滚动性能:只重绘变化区域,不整屏重绘。
2. 数据源:Store 的专辑列表(游标分页加载,不一次全量)。
3. 封面获取:专辑 coverUrl 下载到本地缓存(或复用现有下载器 ensureCover 的逻辑),再交给 terminal-kit 渲染。
4. `src/session/components/grid.ts` 导出纯逻辑部分(选中/分页/布局计算)可单测。

**Blocked by:** 02 — 主屏骨架

- [ ] 网格渲染:封面缩略图 + 专辑名,宽高比正确,选中态高亮
- [ ] 方向键浏览 + 分页 + 回车选中,性能可接受(几百专辑不卡)
- [ ] 封面从 coverUrl 加载成功/失败(缺图显示占位)
- [ ] 纯逻辑(选中/分页/布局)单测
- [ ] typecheck 绿
