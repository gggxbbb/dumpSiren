# 01 — presentation layer 核心

**Status:** ready-for-agent

**What to build:** `src/cli/presentation/` 全套：`terminal.ts`（`detectCaps(env, streams): TerminalCaps`，规则见 spec 的 TerminalCaps 冻结定义——interactive=out&&err TTY 且非 CI；prompts=interactive&&stdin TTY；color 尊重 NO_COLOR/FORCE_COLOR/TERM=dumb；unicode 不支持时 fallback）、`theme.ts`（picocolors 封装：accent=cyan/success=green/warning=yellow/error=red/muted=dim/heading=bold，caps.color=false 时全部透传）、`symbols.ts`（`◆✓✗!·›○` + ASCII fallback `* OK ERR ! · > -`）、`table.ts`（cli-table3 封装：borderless 风格、header bold、CJK 宽度由库处理、终端宽度收窄时压缩而非溢出）、`prompt.ts`/`spinner.ts`/`progress.ts`（clack 封装，非交互模式全部退化为 err 上的静态行/no-op）、`index.ts`（**严格实现 spec 中冻结的 UI 契约签名，一个字符都不能改**）。新增依赖：`@clack/prompts@^1.7.0`、`cli-table3`、`picocolors`（pnpm add）。command 层不许 import 任何 terminal library——本 ticket 只建层，不改 commands/cli.ts。

**Blocked by:** 无

- [ ] `createUI({ out, err, caps })` 返回的 ui 完整实现冻结契约（result/section/info/muted/success/warning/error/cancelled/table/confirm/spinner/progress + readonly caps）
- [ ] 装饰类方法全部写 err；`result()` 与 `table(..., { target: "out" })` 写 out 且无 ANSI
- [ ] `caps.color=false` 时输出零 ANSI；`caps.unicode=false` 时符号落 ASCII fallback
- [ ] 非交互 caps 下 spinner.update/progress.update 为 no-op，stop/done/fail 落 err 静态行
- [ ] `confirm` 在 `caps.prompts=false` 时 throw；clack cancel（Ctrl+C）映射为 `"cancel"`，不抛异常
- [ ] table 在 80 列宽度不溢出，CJK 内容不错位（用 cli-table3 的宽度计算，禁止 string.length）
- [ ] 测试：内存 Writable 注入的 semantic 断言——三种 caps 矩阵（interactive/non-TTY/no-color）× 各方法；table 的 CJK 行、长标题截断/换行、窄宽度；confirm 的 yes/no/cancel 三路径（mock clack 或直接测映射层）
- [ ] `pnpm typecheck` 通过；本 ticket 的测试通过
