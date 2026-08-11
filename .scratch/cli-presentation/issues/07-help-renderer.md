# 07 — help / version 重设计

**Status:** ready-for-agent

**What to build:** 新建 `src/cli/help.ts`：自定义 help renderer，数据取自 commander 活注册表（`program.name()/description()/commands/options`），经 ui 渲染。版式按 spec：`◆ dumpsiren` + 简介（muted 两行内）+ 空行 + `USAGE`（bold heading）`$ dumpsiren <command> [options]` + `COMMANDS`（sync/search/download/dump/serve 五行，命令名 accent、描述 muted、名称列对齐）+ `OPTIONS`（全局 option 同理）+ `EXAMPLES`（`$ dumpsiren sync` / `search "Little Wish"` / `download 953953` / `download "Little Wish"`）。子命令 `--help` 渲染该命令的 usage/arguments/options/description，同一套样式。版式随终端宽度合理收缩，纯文本环境可读。**不要改 cli.ts**——暴露 `installHelp(program: Command, ui: UI): void` 供装配层调用（内部用 `program.configureHelp`/`helpInformation` 挂钩或覆写 `--help` 行为，实现自选，但所有命令的 help 都必须走新 renderer）。version 输出改为 `dumpsiren <version>`。

**Blocked by:** 01 — presentation layer 核心

- [ ] 顶层 help 含五个块（标题/简介/USAGE/COMMANDS/OPTIONS/EXAMPLES），命令名 accent、描述 muted、heading bold
- [ ] 每个子命令 `--help` 也走新 renderer，内容与 commander 注册表一致（不双份维护）
- [ ] version 输出 `dumpsiren 0.1.0` 形态
- [ ] 80 列宽度下布局不破；non-TTY 下零 ANSI 且纯文本可读
- [ ] 测试：构造 commander program + 内存 stream，semantic 断言五块标题、命令行、example 行
- [ ] `pnpm typecheck` 通过
