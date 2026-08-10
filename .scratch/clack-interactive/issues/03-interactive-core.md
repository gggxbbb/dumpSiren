# 03 — 交互原语(interactive.ts 核心)

**Status:** done

**What to build:** 新建 `src/interactive.ts`,实现 spec 冻结契约里的全部原语,供后续 search/download/菜单票据消费:

1. `isInteractive(): boolean` — `Boolean(process.stdout.isTTY && process.stdin.isTTY)`。
2. `cancelOrExit(value: unknown): void` — `isCancel(value)` 时 `cancel("Cancelled.")` + `process.exit(130)`;否则原样返回。所有 clack prompt 结果都必须经过它。
3. `ffmpegGate(ffmpeg: string | undefined): Promise<boolean>` — ffmpeg 已解析 → 立即 `true`;`undefined` 且非 TTY → 静默 `true`;`undefined` 且 TTY → clack `confirm`:文案指明没有 ffmpeg 则元数据(title/artists/cover)无法嵌入音频,产物 = 原始 wav + 分离 sidecar 文件,选项"继续/取消"。取消(含 Ctrl-C)→ `false`。**进程内只弹一次**(模块级缓存已问过)。为可测性,内部实现拆成注入式:`ffmpegGate` 委托给一个接受 `{ isTTY: boolean; confirm: (msg) => Promise<boolean> }` 的内部函数。
4. `ffmpegWarn(ffmpeg: string | undefined): void` — `undefined` 且 TTY → clack `log.warn` 一行非阻塞警告(同后果文案 + "install ffmpeg or pass --ffmpeg <path>");否则静默。供 `download -y` 和 `serve` 用。
5. `groupByAlbum(rows, opts?): AlbumGroup[]` — 纯函数,契约见 spec:按 `albumCid` 分组(null → key `"singles"`、名 "单曲"... 用英文 "Singles",所有新用户可见字符串一律英文);`coverUrlFor` 回调缺省时 `coverUrl: null`;组内 trackNumber 升序(null 最后)再按 name;组的顺序 = 各组首首歌在输入数组中的先后。
6. 所有字符串英文,与现有 CLI 一致。

`pnpm add @clack/prompts`。本票不碰 cli.ts(接线在后续票)。

**Blocked by:** 无

- [x] 五个导出全部符合 spec 契约
- [x] ffmpegGate:已解析→true;非 TTY→静默 true;TTY 拒绝→false;Ctrl-C→false;进程内只弹一次
- [x] groupByAlbum:分组/组内排序/组序保相关性/Singles 组/coverUrlFor 缺省
- [x] 新测试:注入式覆盖 ffmpegGate 四分支与单次性、ffmpegWarn 静默分支、groupByAlbum 全行为、cancelOrExit 用例(mock process.exit)。只跑本测试文件 + typecheck
