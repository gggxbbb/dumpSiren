# 03 — search 命令迁移

**Status:** done

**What to build:** 新建 `src/cli/commands/search.ts`，导出 `runSearch(args: { query: string; json: boolean; limit: number }, store: Store, ui: UI): Promise<void>`（签名可依 commands 统一形态微调，但参数语义不变）。UI 按 spec：human 模式 → `ui.section("Search", `"${query}"`)` + `ui.muted("N results")` + `ui.table([CID/TITLE/ARTIST 三列], rows, { target: "out" })`（table 是唯一写 stdout 的，CID 稳定宽度、左对齐、不截断中文）；`--json` → 仅 `ui.result(JSON.stringify(hits, null, 2))`，零装饰；空结果 → `ui.warning(`No songs match "${query}"`)`。hit 无 Album 时本表格不显示 Album 列（信息层级见 spec：默认只 CID/TITLE/ARTIST）。**删除** `src/search/search.ts` 里的 `formatSearchTable`（clean cutover，迁移其测试到 presentation/command 层语义断言）。不改搜索逻辑、排序、`--limit` 语义。**不要改 cli.ts**（装配由主代理统一做）。

**Blocked by:** 01 — presentation layer 核心

- [x] human 输出：section/hint/results 计数在 err，table 在 out 且无 ANSI 装饰
- [x] `--json` 时 stdout 为合法纯 JSON，err 无任何输出
- [x] 空结果 warning 文案含 query；非空计数含 "N results"
- [x] CJK 标题对齐由 presentation table 保证，`formatSearchTable` 及其引用全部移除
- [x] 业务行为不变：store.search 调用、limit 处理、exit code 语义与现状一致
- [x] 测试：注入内存 stream + 种子 test database（沿用现有 search 测试风格），semantic 断言 table 内容、空结果、JSON 纯净
- [x] `pnpm typecheck` 通过（唯一报错为 src/cli.ts 对已删 `formatSearchTable` 的引用——主代理装配时处理，经 Main 批准为预期中转态；本 ticket 全部文件编译干净）
