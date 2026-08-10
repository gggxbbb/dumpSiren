# 05 — 搜索视图:输入 + 专辑分组结果

**Status:** ready-for-agent

**What to build:** 独立搜索视图,spec:`.scratch/interactive-session/spec.md` 的"搜索"节。

1. `src/session/views/search.ts`:
   - 操作栏「搜索」进入;输入框(terminal-kit inputField,中文输入支持——验证 IME 输入是否可行,不可行则注明限制)。
   - 结果按专辑分组展示:组头封面缩略图 + 专辑名 + 艺术家,组内曲目行。
   - 从结果可:回车进入该专辑详情(复用 04 详情面板)/ 空格多选曲目加入下载队列 / 发起下载。
2. 数据:store.search(q, limit)(FTS,现有内核)。
3. 与主屏导航:Esc 返回主屏,选中结果联动主屏网格选中。
4. 纯逻辑(分组/命中标注)可单测。

**Blocked by:** 02 — 主屏骨架;03 — 专辑网格

- [ ] 搜索输入(含中文)与结果分组展示
- [ ] 从结果进入详情/多选下载
- [ ] Esc 返回主屏;选中联动主屏
- [ ] 纯逻辑单测;typecheck 绿
