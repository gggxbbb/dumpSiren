# CLI Presentation Layer — Spec

Status: ready-for-agent

## Problem Statement

`src/cli.ts` 目前是一个 226 行的三合一文件：commander 接线、业务编排、终端输出（`console.log`/`console.error`/裸 `readline` y-N 确认/`\r` 手写进度）混在一起。没有颜色、没有 spinner、没有进度条；search 表格用 `string.length` 对齐，中文必然错位（代码里注释为"accepted trade-off"）。交互体验停留在老式 Unix script 水平，且 UI 代码散落导致任何视觉调整都要改业务文件。

## Solution

建立独立的 presentation layer（`src/cli/presentation/`），所有终端输出经过统一的 `ui` facade；command 实现迁到 `src/cli/commands/`，`cli.ts` 缩为纯装配层。交互与渲染交给 `@clack/prompts@1.7`（confirm/spinner/progress/log/TTY 与 Unicode 检测）、`cli-table3`（CJK 感知表格）、`picocolors`（集中 theme）。视觉语言：克制的单 accent（cyan）+ 语义色，`◆ ✓ ✗ ! · › ○` 符号体系，section 式层级而非 box/ASCII art。**不改变任何业务行为**：命令语义、参数、exit code、数据库、下载、搜索逻辑全部保持。

## User Stories

1. As a user, I want search results in a clean aligned table, so that CJK titles don't break the layout.
2. As a user, I want a download plan preview with a modern confirm prompt, so that I know exactly what will happen before it starts.
3. As a user, I want Ctrl+C at a prompt to exit gracefully with a neutral "cancelled" state, not an error.
4. As a user, I want a spinner during sync and a real progress bar during each download, so that waits are visible.
5. As a user piping output (`> file`, `| jq`), I want stdout to contain only the result — no decorations, no ANSI — so that scripts never break.
6. As a user of `--json`, I want byte-pure JSON on stdout regardless of the pretty UI.
7. As a user in a non-interactive terminal, I want `download` without `--yes` to fail with a clear message instead of silently reading stdin.
8. As a user, I want a redesigned help page with accent command names, muted descriptions, and examples.
9. As a user on a limited terminal, I want Unicode symbols to fall back to ASCII (`OK`/`ERR`/`*`) instead of mojibake.
10. As a maintainer, I want all color/table/prompt knowledge inside the presentation layer, so that swapping a terminal library never touches commands.

## Implementation Decisions

### Architecture (ADR-0005)

- **`src/cli/presentation/`**: `index.ts`（facade，下方冻结契约）、`theme.ts`（picocolors 集中封装）、`symbols.ts`（符号 + ASCII fallback）、`terminal.ts`（capability 检测）、`table.ts`（cli-table3 封装）、`prompt.ts` / `spinner.ts` / `progress.ts`（clack 封装）。command 不得 import 任何 terminal library。
- **`src/cli/commands/{search,download,sync,dump,serve}.ts`**: 每个导出 `run<Name>(args, deps, ui)`；只做"业务调用 → 组装数据 → 调 ui"。
- **`src/cli/help.ts`**: 自定义 help renderer，数据取自 commander 活注册表（`program.commands`/`.options`），经 ui 渲染；version 输出 `dumpsiren <version>`。
- **`src/cli.ts`**: 纯装配 —— commander 定义、capability 检测、创建 ui、open/close store、调用 command、exit code。

### Stream routing（冻结）

- **结果数据 → stdout**：search table、dump 输出、`--json`。非 TTY 时无 ANSI。
- **一切装饰/状态 → stderr**：section 头、`✓/○/✗/!` 行、spinner、progress、confirm、plan 预览 table。
- 交互终端上两者同屏，视觉与下文 mock 一致；管道时 stdout 纯净。

### Terminal capability（冻结）

```ts
interface TerminalCaps {
  interactive: boolean; // out 和 err 都是 TTY 且非 CI —— 允许动画/装饰
  prompts: boolean;     // stdin 也是 TTY —— 允许交互 prompt
  color: boolean;       // NO_COLOR / FORCE_COLOR / TERM=dumb 等判定
  unicode: boolean;     // 否则 symbols 落 ASCII fallback
}
```

### Frozen presentation API contract

`src/cli/presentation/index.ts` 的导出签名**冻结**，tickets 02–07 按此实现/消费，不得修改：

```ts
export interface TerminalCaps { interactive: boolean; prompts: boolean; color: boolean; unicode: boolean }
export interface UIOptions { out: NodeJS.WritableStream; err: NodeJS.WritableStream; caps: TerminalCaps }
export type ConfirmResult = "yes" | "no" | "cancel";
export interface TableColumn { header: string; align?: "left" | "right"; minWidth?: number }
export interface Spinner {
  update(label: string): void;   // 非交互:no-op
  stop(message?: string): void;  // err 上最终 ✓ 行
  fail(message: string): void;   // err 上最终 ✗ 行
}
export interface Progress {
  update(fraction: number, label?: string): void; // fraction ∈ [0,1];非交互:no-op
  done(message?: string): void;
  fail(message: string): void;
}
export interface UI {
  readonly caps: TerminalCaps;
  result(text: string): void;                          // 纯结果 → out,无装饰
  section(title: string, hint?: string): void;         // ◆ Search  ·  "Wish"
  info(message: string): void;                         // · muted
  muted(message: string): void;                        // dim 行,无符号
  success(message: string): void;                      // ✓
  warning(message: string): void;                      // !
  error(message: string, detail?: string): void;       // ✗ + 缩进 detail
  cancelled(message: string): void;                    // ○
  table(columns: TableColumn[], rows: string[][], opts?: { target?: "out" | "err" }): void; // 默认 err
  confirm(message: string, opts?: { initial?: boolean }): Promise<ConfirmResult>; // 需 caps.prompts,否则 throw
  spinner(label: string): Spinner;
  progress(label: string): Progress;
}
export function createUI(opts: UIOptions): UI;
```

### Frozen download events contract

下载改为**串行**（并发池仅从 download 路径移除，`sync` 保留 `pooled`，理由见 ADR-0005）。`DownloadOptions` 追加纯可选字段（默认全部 no-op，现有行为与测试不变）：

```ts
export interface DownloadEvents {
  onSongStart?(song: LibraryRow, index: number, total: number): void;
  onProgress?(song: LibraryRow, received: number, totalBytes: number | null): void; // 字节级,含 resume 已收部分
  onSongDone?(result: DownloadResult, index: number, total: number): void;
}
// DownloadOptions 增加: events?: DownloadEvents
```

### Command 行为（逐命令 UI 规格）

- **search**: `◆ Search  ·  "<query>"`（err）+ `N results`（muted, err）+ table（CID/TITLE/ARTIST,out）。`--json` 时只有 `ui.result(JSON)`，零装饰。空结果：`! No songs match "<query>"`（err，warning）。
- **download**: `◆ Download` + `N songs selected` + plan table（err）+ `ui.confirm("Start download?")`。`--yes` 跳过。非 TTY 且无 `--yes` → `✗ non-interactive terminal — pass --yes to confirm the plan` + exit 1。cancel/`no` → `○ Download cancelled`，exit 0。逐首：`◆ Downloading  ·  i / N` + 歌名 + 单条进度条（`totalBytes` 未知时显示已收 MB 不假装百分比）。最终 `✓ Download complete · N songs · <size> · <time>`；有失败时另起 `✗ Failed N song(s)` 并 exit 1。
- **sync**: `◆ Syncing SIREN metadata` spinner，进度经 `update("Albums 187 / 291")` 类文本；完成 `✓ Sync complete · 898 songs · 291 albums · 2.4s`；失败 `✗ Sync failed` + detail。
- **dump**: 输出走 `ui.result`（stdout 纯净）；`--out` 写文件后 `✓ Wrote <path>`（err）。格式非法 → `ui.error` + exit 1。
- **serve**: 启动信息 `✓ dumpsiren console listening at http://host:port` + ffmpeg 状态 `·` muted 行。
- **help**: `◆ dumpsiren` + 简介 + USAGE/COMMANDS/OPTIONS/EXAMPLES 块，command 名 accent、描述 muted、heading bold。
- **错误统一**: 默认不显示 stack trace；`ui.error(msg, detail)` 的 detail 为 error.message。业务层 error 不吞。

### Theme / symbols（冻结）

accent=cyan，success=green，warning=yellow，error=red，muted=dim，正文=terminal default。符号：`◆ ✓ ✗ ! · › ○`，fallback `* OK ERR ! · > -`。

### Testing Decisions

- presentation formatter 为纯函数，直接单测（search table 行、summary 文案、CJK 内容）。
- facade 单测用内存 Writable stream 注入，断言 **semantic 文本**（含 "5 songs"、"Download cancelled"），不断言 ANSI 字节。
- 三个模式矩阵：interactive / non-TTY / JSON。
- download events hook：在现有 downloader 测试风格（mock HTTP + temp dir）上断言 onSongStart/onProgress/onSongDone 触发顺序与参数。
- 现有全部测试必须不修改地通过（业务行为不变的硬证据）。

## Out of Scope

- TUI / React / Ink / blessed —— 本次是传统 CLI 美化，明确禁止。
- 业务逻辑变更（schema、API client、URL、命名、搜索算法、参数语义、exit code）。
- 给 domain model（Song/Album/DownloadTask）加展示字段。
- serve 的 web 前端（public/）任何改动。
- i18n。

## Further Notes

- clack 1.7.0 已核实导出 `progress` / `spinner` / `confirm` / `select` / `log` / `unicodeOr` / `isCI` / `isTTY`，无需额外 progress 或 Unicode 检测依赖。
- ADR-0005 记录了依赖选型、流切分规则、串行下载及其理由，具有约束力。
- 视觉验收基准见 grilling brief（paste-1）第三十二节的三个完整 CLI 会话 mock。
