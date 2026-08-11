# 08 — 终审：散落输出清扫 + 全量验证

**Status:** done

**What to build:** 装配完成后的终审 ticket（主代理先做 cli.ts 装配再派发）。① 全仓 grep `console\.(log|error|warn)` / `process\.std(out|err)\.write` / `readline`：command 与业务层（src/cli/commands/、src/download、src/search、src/sync、src/dump、src/server、src/store、src/siren）必须零命中；仅允许 src/cli/presentation/ 与 src/cli.ts 装配层的最小必要命中（如 program 输出接管）。② `src/search/search.ts` 无 `formatSearchTable` 残留。③ 全量 `pnpm test` / `pnpm typecheck` / `pnpm build` 通过。④ 真实终端冒烟：构建后跑 `node dist/cli.js --help`、`search`、`sync`（可用 `--db` 指向临时库）、`download --yes`（mock 不便，至少验证 plan/confirm 渲染与 cancel 路径）、非交互管道（`search ... | cat` 验证 stdout 无 ANSI、`--json` 纯净）。⑤ 核对 spec 的验收基准（grilling brief 第三十二节 mock）逐条打勾，产出验收报告追加到本 ticket 的 `## Comments`。

**Blocked by:** 03 — search 命令迁移; 04 — sync 命令迁移; 05 — download 命令迁移; 06 — dump / serve 命令迁移; 07 — help / version 重设计

- [x] 业务/command 层 grep 零命中（console/stdout.write/readline）
- [x] 全量测试、typecheck、build 通过
- [x] 真实终端四类冒烟（help/search/sync/download + 管道纯净性）结果记录在本 ticket
- [x] spec 验收基准逐条核对记录
- [x] 验收报告写入 ## Comments

## Comments

### 终审验收报告（2026-08-11，acceptance agent 执行）

**结论：全部通过，Status → done。** 验证环境：Windows 11 + Windows Terminal，构建产物 `dist/cli.js`，临时库 `%TEMP%\tmp.WFbxbv1OXX\accept08.db`（真实 sync 种子，898 songs / 291 albums），PTY 冒烟经受管 PTY 进程执行，管道冒烟经 stdout/stderr 分流落盘字节级检查。

#### ① grep 清扫（src/ 全量）

- `console\.(log|error|warn)`：**0 命中**（整个 src/，含 presentation 与 cli.ts——比要求更干净；presentation 经注入的 `out`/`err` stream 写出）。唯一 `console.` 文本命中是 serve.ts 注释里的 "web console"，非调用。
- `process\.std(out|err)\.write`：**0 命中**（整个 src/）。
- `readline`：**0 命中**（整个 src/）。
- `formatSearchTable`：全仓仅存在于 .scratch 票据文档，**源码零残留**；`src/search/` 目录已空（文件全删）。
- 附带核对：`src/cli/commands/` 无 `@clack/picocolors/cli-table3/readline` import（User Story 10 的隔离性）。

#### ② 全量验证

- `pnpm test`：**19 files / 176 tests 全过**（3.75s）。
- `pnpm typecheck`：`tsc --noEmit` 零报错。
- `pnpm build`：成功，`dist/cli.js` 生成。

#### ③ 真实终端冒烟（build 后 `node dist/cli.js`）

**help / version**
- `--version` → `dumpsiren 0.1.0`，exit 0 ✓
- `--help`（stdout，管道无 ANSI）：`◆ dumpsiren` + 简介 + USAGE / OPTIONS / COMMANDS / EXAMPLES 五块齐全；commander 默认样式（`Usage: ... [options] [command]`）零残留 ✓。子命令 `download --help` / `search --help` 同款（ARGUMENTS / OPTIONS / GLOBAL OPTIONS）✓
- `FORCE_COLOR=1` 下 `cat -v` 实证 theme：`◆` 与 command/option 名 `^[[36m` cyan accent，heading `^[[1m` bold，描述 `^[[2m` dim ✓

**search**（种子库真实查询）
- 管道分流：`search "Wish"` → stdout 仅 table（CID/TITLE/ARTIST + 5 行，0 ESC），stderr 仅 `◆ Search  ·  "Wish"` + `5 results`，exit 0 ✓
- CJK 对齐：`search "夏日远去之后"` 两行（`夏日远去之后` / `夏日远去之后 (Instrumental)`）的 ARTIST 列**显示列均为 40**（按宽字符=2 列计算）——cli-table3 CJK 感知对齐实证，`string.length` 时代会错位 6 列 ✓
- `--json`：stdout 为可解析纯 JSON 数组（5 条），**stderr 0 字节**，0 ESC ✓（User Story 6）
- 空结果：`! No songs match "zzzzqqqq"`（stderr warning），stdout 0 字节，exit 0 ✓

**sync**（真实全网同步）
- 管道模式：stdout 0 字节；stderr 静态两行 `◆ Syncing SIREN metadata  ·  <db>` + `✓ Sync complete · 898 songs · 291 albums · 4.8s`；**0 个 `\r`、0 个 ESC** ✓
- PTY 模式：spinner 动画实证（`◒/◐/◓` 帧 + `Fetching song and album lists` → `Songs 2/898` → `Albums 287/291...`），终态 `✓ Sync complete · 898 songs · 291 albums · 4.9s`，exit 0 ✓

**download**（真实下载两首：夏日远去之后 53.8MB flac、永恒之春 34.7MB flac）
- 非交互无 `--yes`：plan 预览渲染于 stderr（`◆ Download` + `1 songs selected` + plan table），随后 `✗ non-interactive terminal — pass --yes to confirm the plan`，**exit 1**，stdout 0 字节 ✓（User Story 7）
- PTY `--yes`：单条进度条动画（`◐ ━━━━… Downloading · 1 / 1 · 夏日远去之后`），终态 `✓ <路径>.flac` + `✓ Download complete · 1 songs · 53.8 MB · 8.5s`，exit 0 ✓
- 管道 `--yes`：progress 正确 no-op（0 `\r`、0 ESC），stderr 为 plan + `✓ …flac` + `✓ Download complete · 1 songs · 34.7 MB · 4.5s`；文件落盘（flac + cover.jpg）✓
- 交互 `n`：clack confirm（`○ Yes / ● No`）→ `○ Download cancelled`，**exit 0** ✓
- 交互 Ctrl+C：`○ Download cancelled`，**exit 0**，中性 cancel 而非报错 ✓（User Story 3）

**dump**
- `--format json | cat`：stdout 纯 JSON（898 行可解析），stderr 0 字节，0 ESC ✓
- 非法格式：`✗ unknown format "yaml" — expected json | csv | xml`（stderr），exit 1 ✓
- `--out dump.csv`：`✓ Wrote dump.csv`（stderr，FORCE_COLOR 下 `^[[32m` 绿色 ✓），CSV 落盘 ✓

**serve**（附带冒烟）：`✓ dumpsiren console listening at http://127.0.0.1:19876` + ffmpeg 状态行（stderr），stdout 0 字节，`GET /api/search?q=Wish` → 200 ✓

#### ④ spec 验收基准逐条核对

| 条目 | 结果 | 证据 |
|---|---|---|
| US1 CJK 表格对齐 | ✅ | ARTIST 列两行同显示列 40 |
| US2 plan 预览 + 现代 confirm | ✅ | clack `◆ Start download? ○ Yes / ● No` |
| US3 Ctrl+C 中性 cancel | ✅ | `○ Download cancelled` exit 0 |
| US4 sync spinner + download 进度条 | ✅ | PTY 动画帧实证 |
| US5 管道 stdout 纯净无 ANSI | ✅ | search/dump/download stdout 均 0 ESC |
| US6 `--json` 字节纯 JSON | ✅ | JSON.parse 通过，stderr 0 字节 |
| US7 非交互无 --yes 明确报错 | ✅ | `✗ non-interactive terminal — pass --yes…` exit 1 |
| US8 重设计 help | ✅ | 五块结构 + accent/muted/bold |
| US9 符号 ASCII fallback | ✅ | 去掉 CI/WT_SESSION 等环境变量后 `◆→*`、`✗→ERR`（`* OK ERR ! · > -` 与冻结表一致） |
| US10 presentation 层隔离 | ✅ | grep 零命中 + commands 无 terminal lib import |
| 流切分（结果→stdout / 装饰→stderr） | ✅ | 全部命令分流字节级实证 |
| 符号体系 `◆ ✓ ✗ ! · › ○` | ✅ | symbols.ts 与实测输出一致 |
| Theme（cyan/green/yellow/red/dim） | ✅ | 36m/32m/31m/2m ANSI 实证（warning 黄走 clack/picocolors 统一封装，单测覆盖） |
| 错误不显示 stack trace | ✅ | 各错误路径仅 `✗ msg — detail` |
| 业务行为不变 | ✅ | 176 个既有测试未修改全过 |

**与 mock 基准对照**：search/sync/download/help 的实机输出与 spec「Command 行为」逐条渲染规格（即 grilling brief 三十二节 mock 的固化）逐项一致；sync 终态行连数字都与 mock 同形（`✓ Sync complete · 898 songs · 291 albums · 4.8s`）。

**观察项（非阻塞）**：spec 行文 serve 的 ffmpeg 状态写作「`·` muted 行」，实现用 `ui.muted`（dim 无符号）。ticket 06 的实施契约明确指定了 `ui.muted(...)` 且其勾选已通过，认定为票据级有意决议，不算偏差。

**PTY 日志渲染说明（非产品问题）**：受管 PTY 日志查看器把带 ANSI 的 plan table 头渲染成 `TITLEARTIST` 粘连；同场景 FORCE_COLOR 管道字节级实证 header 间距正确（`^[[1mTITLE^[[22m          ^[[1mARTIST^[[22m`），确认为日志查看器剥离转义序列的显示伪影。
