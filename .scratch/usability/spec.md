# dumpSiren — Usability Batch (v0.4.0)

Status: ready-for-agent

## Problem Statement

核心功能（tickets 01–09 + CLI presentation）已全部落地，但日常使用仍有几处摩擦：ffmpeg 路径 / 下载目录每次都要敲；命令名太长；sync 刷完不知道"有什么变化"；启动 web 控制台还要手动开浏览器；浏览全库是 900 首平铺、下载只能逐首点。

## Solution

六个小而独立、不改变任何既有行为语义的易用性改进（CLI 5 项 + web 2 项，其中一项跨 CLI/web）：

1. **持久化默认值** —— `~/.config/dumpsiren/config.json`（`$DUMPSIREN_CONFIG` 可覆盖，供测试/高级用户）持久化 `db` / `dir` / `ffmpeg` 三个键；新增 `dumpsiren config get|set|unset` 命令；装配优先级：显式 flag > config > 内置默认。
2. **命令别名** —— `s/se/dl/st/v/d/sv/c`（commander `.alias()`），help 的 COMMANDS 列自动显示 `name|alias`。
3. **sync 变化报告** —— 对比刷新前后镜像的 CID 集合，完成行追加 `· +12/-3 songs · +2 albums` 之类摘要（无变化时不出现）。
4. **serve --open** —— 启动后按平台（open / cmd start / xdg-open）尽力打开默认浏览器，失败静默。
5. **web 专辑分组浏览** —— browse 按专辑折叠成 `<details>` 组（track 顺序保留，无专辑的歌归"单曲"），不再截断前 50 首；搜索仍是平铺表。
6. **web 一键下载全部** —— `POST /api/download-all`（单飞，缺啥下啥，全在盘上则 200 `started:false`）+ `/api/download-all/progress` SSE（start/song-done/complete 帧），复用 sync 的 SSE 单飞模式（抽出 `SseJob` helper）。

## Implementation Decisions

- 新增 `src/lib/config.ts`（纯读写，畸形文件读为空 config）与 `src/lib/open.ts`（`openCommandFor` 纯函数 + 尽力而为的 `openBrowser`）。
- `Store` 接口新增 `cids(): { songs: string[]; albums: string[] }`（只读两个 cid 列表，为 sync diff 的最小缝）。
- `runSyncCommand` 在 runSync 前快照 `store.cids()`，成功后算集合差；只报数量不报名字，mirror 仍是唯一事实源。
- server 的 sync 与 download-all 共用同一个 `SseJob` helper（`createSseJob` + `sseStream`），行为与旧 sync SSE 逐帧等价（测试为证）。
- download-all 的 missing 集合 = `library()` 中 wav/flac 均不存在的行（与 `/api/status` 同一判定）。
- web 前端仍是无构建 vanilla SPA（ADR-0003 不变）；`#results` 从单一 `<table>` 改为容器 div，搜索/浏览各自渲染表或 `<details>` 组；行渲染抽成 `makeRow`。
- **不改变**：业务语义、参数语义、exit code、数据库 schema、下载/搜索/同步逻辑。

## Testing Decisions

- config 纯函数用 `$DUMPSIREN_CONFIG` 指向临时文件测读写/合并/unset/畸形容错；`runConfig` 命令用 MemoryStream 测 stdout/stderr 路由与 exit code。
- `openCommandFor` 纯函数测三平台命令。
- sync diff：首刷 `+N songs`、无变化时省略段、增删混合 `+1/-1 songs · -1 albums`。
- server download-all：gated fetch 确定性测 SSE 帧序列（首首的 `start` 帧在 POST 同步广播、无法被订阅，断言从第二首开始）、409 单飞、全在盘 200、逐首失败仍汇总 complete。
- help 测试镜像新注册表（别名 + config 命令）；因 config 带参数使 COMMANDS 列变宽、描述换行，对齐断言改为按"描述前两个词"定位列起点。

## Out of Scope

- 配置热重载、`config` 的 TOML/YAML 格式、按专辑之外的分组维度（艺人/年份）。
- download-all 的取消/暂停、断点续传之外的任务队列。
- serve --open 的端口探测（`--port 0` 自动分配时的 URL 打印）。

## Further Notes

- 版本从 0.3.0 → 0.4.0（package.json 与 cli.ts 同步），未 push/未 publish。
- README 特性/用法已同步更新；测试计数更新为实际值。
