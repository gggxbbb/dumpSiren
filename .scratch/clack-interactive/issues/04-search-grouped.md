# 04 — search:专辑分组展示 + 交互搜索

**Status:** ready-for-agent

**What to build:** 改造 `search` 命令,分流规则(spec 原则 1):

1. **非 TTY 或 `--json`:现版输出一字不动**(`formatSearchTable` / JSON)。
2. **TTY 有 `<query>`**:直接搜索,结果用新的分组渲染:对每个 `AlbumGroup`(03 的 `groupByAlbum`,coverUrlFor 用 `coverUrlForStore(store)`)——组头先 `coverToSixel(group.coverUrl)` 输出封面(coverUrl null 或抛错 → 跳过图片),再一行 `专辑名 — artists`,组内每首歌一行 `cid  NN. name — artists`(trackNumber null 不显示 NN)。无专辑组组头为 "Singles",无封面。
3. **TTY 无 `<query>`**:先 `ffmpegGate`(见 05 注:search 不消费 ffmpeg,但 spec 规定门槛在"除 dump 外一切 TTY 命令的第一个交互元素之前"——含 search)→ clack `text` 问 query(`cancelOrExit`)→ 搜索 → 同一分组渲染。零结果打印 "no matches" 类信息。
4. commander 的 `<query>` 改成 `[query]`;非 TTY 缺 query → 报错打印用法(现版必填语义)。
5. cli.ts 里 search action 按 `isInteractive()` 分流;保持瘦——分组渲染函数放 `src/interactive.ts` 或 `src/search/render.ts`(若 03 已占 interactive.ts,与其协调归属;渲染函数是纯字符串组装 + process.stdout.write,可单测纯函数部分)。

**Blocked by:** 02 — sixel 封面渲染;03 — 交互原语

- [ ] TTY 有参:分组渲染(封面 sixel + 组头 + 歌曲行),封面失败静默降级为无图
- [ ] TTY 无参:ffmpegGate → text prompt → 分组渲染;Ctrl-C 走 cancelOrExit(130)
- [ ] 非 TTY / --json:输出与现版逐字节一致;非 TTY 缺 query 报错
- [ ] 现有 search 测试全绿;新增:分组渲染纯函数测试(种子 LibraryRow 组 → 断言文本结构,封面部分 stub)
