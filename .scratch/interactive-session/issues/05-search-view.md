# 05 — 搜索视图:输入 + 专辑分组结果

**Status:** done

**完成备注(票 05,wave 3):**
- 产出:`src/session/views/search.logic.ts`(纯逻辑)+ `src/session/views/search.ts`(组件)+ `tests/session/search.logic.test.ts`(15 用例)+ `tests/session/search.smoke.ts`(pty 冒烟,exit 0)。
- 组件接口:`createSearchView(opts: { term, store, onOpenAlbum({cid|null,name,artists,coverUrl}), onDownloadSongs(songs: LibraryRow[]), onExit(), limit?, onSearch? })` → `{ render(), focus(), destroy(), selectedAlbum() }`。空格多选(✓ 标注,底部提示「已选 N 首」),D 键以结果顺序调 onDownloadSongs;Enter 调 onOpenAlbum;Esc 调 onExit。
- 选中联动主屏:视图暴露 `selectedAlbum()`(当前选中曲目所属专辑),由 07 接线路由时同步主屏网格选中(本波不做 main.ts 接线)。
- IME 中文输入验证:inputField 支持 —— IME 候选/上屏 UI 属终端模拟器层,上屏文本以 UTF-8 字节到达,terminal-kit 按多字节解码为单字符事件(isCharacter),inputField 逐字插入(源码级验证 lib/Terminal.js + lib/inputField.js);限制:应用内无候选窗预览;终端侧无 IME 的环境(老式 SSH/console)需粘贴兜底(terminal-kit 未启用 bracketed paste,粘贴走同一字符事件路径)。pty 冒烟以真实 CJK 字节输入验证。
- 07 接线注意:app.ts 全局 key 监听注册早于组件,输入期间 Esc 由组件先截获(abort+onExit),结果态 Esc 调 onExit —— 07 需保证同一 Esc 不双重导航;真实空格键名是 `' '`(非 `'SPACE'`,组件两者都处理)。

**What to build:** 独立搜索视图,spec:`.scratch/interactive-session/spec.md` 的"搜索"节。

1. `src/session/views/search.ts`:
   - 操作栏「搜索」进入;输入框(terminal-kit inputField,中文输入支持——验证 IME 输入是否可行,不可行则注明限制)。
   - 结果按专辑分组展示:组头封面缩略图 + 专辑名 + 艺术家,组内曲目行。
   - 从结果可:回车进入该专辑详情(复用 04 详情面板)/ 空格多选曲目加入下载队列 / 发起下载。
2. 数据:store.search(q, limit)(FTS,现有内核)。
3. 与主屏导航:Esc 返回主屏,选中结果联动主屏网格选中。
4. 纯逻辑(分组/命中标注)可单测。

**Blocked by:** 02 — 主屏骨架;03 — 专辑网格

- [x] 搜索输入(含中文)与结果分组展示
- [x] 从结果进入详情/多选下载
- [x] Esc 返回主屏(经 onExit,路由 07 接线);选中联动主屏(selectedAlbum() 暴露,07 接线)
- [x] 纯逻辑单测(15 用例);typecheck 绿
