# clack-interactive — Spec

Status: ready-for-agent

## Problem Statement

CLI 的终端交互目前是三处裸实现:download 的 `readline` y/N 确认、sync 的 `\r` 原地刷进度、其余全靠 `console.log`。体验薄、无取消语义、无分组视图。用户要用 `@clack/prompts` 重建交互层:参数足够时保持现版行为但美化输出;缺参数时(TTY)进入交互模式;搜索结果按专辑分组展示并嵌入专辑封面(sixel 原图)。

## 核心原则(用户定稿,不可违背)

1. **分流**:CLI 参数足够 → 现版行为一致 + 美化输出;参数缺省且 TTY → 交互模式补齐。**非 TTY / `--json` / 管道 = 现版代码路径原样,零 clack,绝不 prompt。**
2. **终端图片 = 能力检测 + 多协议适配**(2026-08-10 用户修订,废止原"sixel-only 无探测"原则,ADR-0006):渲染优先级 Kitty Graphics Protocol → iTerm2 OSC 1337 → sixel(仅检测到明确支持时启用)。禁用字符画/半字符/ANSI 色块模拟图片。检测基于环境变量(TERM / TERM_PROGRAM / COLORTERM / WT_SESSION / KITTY_WINDOW_ID)。
3. **脚本契约不受任何影响**:`-y` / `--json` / 重定向输出的行为字节级不变(除美化外)。

## Solution

### search

- 有 `<query>`:直接搜索。TTY 下结果**按专辑分组打印**:每组组头 = 专辑封面(sixel)+ 专辑名 + 艺术家,组内歌曲行(CID、歌名、artists、trackNumber)。无专辑的歌归入单曲组。
- 无 `<query>`(TTY):clack `text` 输入 query → 同样的分组展示。
- 非 TTY / `--json`:现版输出不变。

### download

- 有 `<target...>`:现版 resolve → 计划用 clack `groupMultiselect` 按专辑分组展示(默认全选,用户可取消勾选)替代 readline y/N;`-y` 跳过确认直接下载。
- 无 target(TTY):交互式搜索(clack `text` → 现有 FTS search)→ 结果进同一个 groupMultiselect → 确认后下载。
- 下载过程:clack `tasks` 逐曲一行——下载中(字节百分比,来自新 `onBytes` 钩子)→ 封装中(仅 FLAC 路径,不确定态)→ ✓ / ✗。
- 全部结束后:总览成功/失败计数;失败项列出原因;有失败时 `confirm` 提供重试入口,重试失败子集,循环直到无失败或用户放弃。
- 非 TTY:现版路径(readline 确认/`-y`/逐行结果)不动。

### ffmpeg 门槛

无 `--ffmpeg` 且 PATH 兜底落空时:

- 除 `dump` 外一切 TTY 命令的**第一个交互元素之前**弹 clack `confirm`:指明没有 ffmpeg 则元数据(标题/艺术家/封面)无法封入音频,产物 = 原始 wav + 分离 sidecar;选项 **继续 / 取消**,取消 = 中止该命令。进程内只弹一次。
- 无交互但消费 ffmpeg 决策的路径(`download -y`、`serve` 启动):TTY 下打一行美化警告,非阻塞。
- `sync`(不消费 ffmpeg 也无交互)、非 TTY、`--json`:静默。

### 其余命令

- `sync`:clack `spinner` + 阶段进度(songs x/y → albums x/y)→ `outro` 汇总。替换 `\r` 行。
- `serve`:无 prompt;启动后 `note` 展示 URL;ffmpeg 警告按上面规则。
- `dump`:commander 的 `requiredOption("--format")` 降级为普通 option;TTY 缺省时 `select`(json/csv/xml);非 TTY 缺省时报错(现版语义)。
- 裸 `dumpsiren`(无子命令,TTY):主菜单——镜像状态头(上次同步时间、歌曲/专辑数)+ `select` 五个命令,选中进入对应流程。
- Ctrl-C:prompt 阶段 `isCancel` → 退出码 130;下载中 SIGINT 直接终止,`.part` 续传状态天然存活(现状已具备)。

## 冻结契约(跨票据)

```ts
// src/download/part.ts — 第 4 个可选参数;resume 时 received 从已有 partSize 起算(百分比正确)
downloadToPart(sourceUrl: string, partPath: string, fetchImpl: typeof fetch,
  onBytes?: (received: number, total: number | null) => void): Promise<void>

// src/download/downloader.ts — DownloadOptions 新增可选字段;不传则零开销、行为不变
export type SongEvent =
  | { type: "progress"; song: LibraryRow; received: number; total: number | null }
  | { type: "phase"; song: LibraryRow; phase: "download" | "convert" | "done" | "failed"; error?: string };
// DownloadOptions.onSongEvent?: (event: SongEvent) => void

// src/terminal-image.ts — 统一渲染器接口;detection 返回 null = 终端不支持任何协议(调用方跳过图片)
export interface ImageRenderer {
  readonly kind: "kitty" | "iterm2" | "sixel";
  supported(): boolean;
  render(image: Buffer, opts?: { maxWidthPx?: number }): Promise<string>;
  clear(id?: string): string;  // kitty 支持删除;iterm2/sixel 返回 ""
}
export function detectRenderer(env?: NodeJS.ProcessEnv): ImageRenderer | null
// 便捷入口:fetch + sharp 解码/缩放 + detect + render;终端不支持 → null;fetch/解码失败 → 抛错(调用方 catch)
export async function renderCoverImage(
  coverUrl: string,
  opts?: { maxWidthPx?: number; fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv },
): Promise<string | null>  // maxWidthPx 默认 256

// src/interactive.ts
export function isInteractive(): boolean  // stdout.isTTY && stdin.isTTY
export async function ffmpegGate(ffmpeg: string | undefined): Promise<boolean>  // 规则见上;取消/拒绝 → false
export function ffmpegWarn(ffmpeg: string | undefined): void  // -y / serve 的一行非阻塞警告
export function cancelOrExit(value: unknown): void  // isCancel → cancel() + process.exit(130)
export interface AlbumGroup {
  key: string;             // albumCid ?? "singles"
  albumName: string;       // 无专辑 → "单曲"
  coverUrl: string | null;
  songs: LibraryRow[];     // trackNumber 升序,null 最后,再按 name
}
export function groupByAlbum(
  rows: LibraryRow[],
  opts?: { coverUrlFor?: (row: LibraryRow) => string | null },
): AlbumGroup[]  // 组的顺序 = 各组首首歌在输入中的先后(保相关性)
```

## Implementation Decisions

- 新文件:`src/interactive.ts`(全部 clack 流程与原语)、`src/terminal-image.ts`(sixel 编码)。`cli.ts` 保持瘦:action 内按 `isInteractive()` + 参数充分度分流。
- 新依赖:`@clack/prompts`(运行时)、`sharp`(图片解码/缩放/转码,prebuilt 原生)、`sixel`(sixel 编码,fallback 路径专用)。解码统一走 sharp(JPEG/PNG/WebP 通吃),不再有 jpeg-js/pngjs。
- 渲染器实现(ADR-0006):kitty = APC `ESC_Ga=T,f=100,…` base64 分块(4096)输出 PNG;iTerm2 = `ESC]1337;File=inline=1…:<base64> BEL`;sixel = sharp 出 RGBA → `sixel` 包 `image2sixel` 编码。**sixel 只在检测命中时启用,且一律经 `sixel` 包,不再维护手搓编码器。**
- 检测(env 注入可测):kitty ← TERM 含 "kitty" / KITTY_WINDOW_ID / TERM_PROGRAM ∈ {WezTerm, ghostty, kitty};iterm2 ← TERM_PROGRAM = iTerm.app;sixel ← WT_SESSION / TERM 含 "sixel" / TERM ∈ {foot, mlterm} / TERM_PROGRAM = mintty;都不命中 → null(无图,静默跳过)。
- 封面字节 fetch 用全局 fetch(可注入),尺寸上限防御(>20MB 拒绝)。
- `formatSearchTable` 现版表格在非 TTY 继续用;TTY 分组展示是新渲染函数。
- 所有面向用户的新字符串用英文(与现有 CLI 一致)。

## Testing Decisions

- **渲染器协议**:kitty 序列结构(APC 分块、m 续传标志、ESC \ 收尾、f=100 PNG);iTerm2 序列结构(OSC 1337 头 + base64 + BEL);sixel 路径经真实小图断言 introducer/FINALIZER;检测矩阵用 env fixture 全覆盖(kitty/iterm2/sixel/null 各分支 + 优先级:WezTerm 命中 kitty 而非 sixel)。
- **进度钩子**:downloader 测试用假 fetch 断言 `onBytes` 累计值与 total;`onSongEvent` 的 phase 序列(download→done,失败路径 failed+error)。
- **groupByAlbum**:纯函数,种子行断言分组/排序/单曲组。
- **ffmpegGate/isInteractive 分流**:注入式测试(参数化 isTTY/答案),不碰真 TTY。
- clack 流程本身不进单测;真终端 pty 冒烟(hub pty 驱动)覆盖:裸菜单、search 交互、download groupMultiselect、ffmpeg 门槛。
- 现有全部测试套件必须保持绿。

## Out of Scope

- 协议主动探测(发送 query 序列读响应)——v1 只做环境变量检测。
- web 控制台前端改动(serve 仅加 URL note)。
- `ffmpeg -progress` 解析(封装阶段是不确定态)。
- 搜索结果的 relevance 排序改动(沿用现版 rank)。
