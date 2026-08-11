# 04 — sync 命令迁移

**Status:** ready-for-agent

**What to build:** 新建 `src/cli/commands/sync.ts`，导出 `runSyncCommand(store: Store, dbPath: string, ui: UI): Promise<void>`。UI 按 spec：`ui.section("Syncing SIREN metadata")` + spinner（label 随 runSync 的 progress callback 更新为 `Songs <fetched>/<total>` / `Albums <fetched>/<total>` 形态）；完成 `spinner.stop("Sync complete · <songs> songs · <albums> albums · <elapsed>s")`；失败 `spinner.fail("Sync failed")` + `ui.error` 带 detail（err.message），exit code 1。非交互 caps 下 spinner 自动退化为静态行（presentation 层已保证），command 不做 TTY 分支。计时用 `performance.now()`，一位小数。业务不变：`runSync(createSirenApi(), store, cb)` 调用、full-refresh 行为、exit code 语义原样。**不要改 cli.ts。**

**Blocked by:** 01 — presentation layer 核心

- [ ] 交互模式：spinner label 反映 Songs/Albums 两阶段进度；非交互模式：只有最终结果行，无动画无 `\r`
- [ ] 完成文案含三要素：songs 数、albums 数、耗时秒（如 `Sync complete · 898 songs · 291 albums · 2.4s`）
- [ ] 失败路径：`✗ Sync failed` + 缩进错误 detail，exit code 1，无 stack trace
- [ ] runSync 调用与进度 callback 语义不变（cb 的 phase/fetched/total 原样消费）
- [ ] 测试：mock SirenApi + 真实临时 SQLite（沿用 tests/sync 风格），注入内存 stream，断言完成/失败两条路径的 semantic 输出
- [ ] `pnpm typecheck` 通过
