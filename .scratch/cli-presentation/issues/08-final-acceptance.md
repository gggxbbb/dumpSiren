# 08 — 终审：散落输出清扫 + 全量验证

**Status:** ready-for-agent

**What to build:** 装配完成后的终审 ticket（主代理先做 cli.ts 装配再派发）。① 全仓 grep `console\.(log|error|warn)` / `process\.std(out|err)\.write` / `readline`：command 与业务层（src/cli/commands/、src/download、src/search、src/sync、src/dump、src/server、src/store、src/siren）必须零命中；仅允许 src/cli/presentation/ 与 src/cli.ts 装配层的最小必要命中（如 program 输出接管）。② `src/search/search.ts` 无 `formatSearchTable` 残留。③ 全量 `pnpm test` / `pnpm typecheck` / `pnpm build` 通过。④ 真实终端冒烟：构建后跑 `node dist/cli.js --help`、`search`、`sync`（可用 `--db` 指向临时库）、`download --yes`（mock 不便，至少验证 plan/confirm 渲染与 cancel 路径）、非交互管道（`search ... | cat` 验证 stdout 无 ANSI、`--json` 纯净）。⑤ 核对 spec 的验收基准（grilling brief 第三十二节 mock）逐条打勾，产出验收报告追加到本 ticket 的 `## Comments`。

**Blocked by:** 03 — search 命令迁移; 04 — sync 命令迁移; 05 — download 命令迁移; 06 — dump / serve 命令迁移; 07 — help / version 重设计

- [ ] 业务/command 层 grep 零命中（console/stdout.write/readline）
- [ ] 全量测试、typecheck、build 通过
- [ ] 真实终端四类冒烟（help/search/sync/download + 管道纯净性）结果记录在本 ticket
- [ ] spec 验收基准逐条核对记录
- [ ] 验收报告写入 ## Comments
