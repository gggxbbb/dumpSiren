# dumpSiren

塞壬唱片（Monster Siren）本地曲库工具：把 [monster-siren.hypergryph.com](https://monster-siren.hypergryph.com/music) 的全量音乐元数据镜像进本地 SQLite，支持全文检索、apt 风格的按需下载，以及一个内嵌的网页控制台。

## 特性

- **全量镜像** — `sync` 把全部歌曲 / 专辑元数据（含音频 URL）拉进本地 SQLite，每次全量刷新，CDN URL 轮换、改名、专辑重排自动修正
- **双语全文检索** — FTS5 trigram 索引，中文按子串搜（"大决战" 命中 "毛茸茸大决战！"），按相关性排序
- **apt 风格下载** — 目标可以是 CID、通配符（`Sparkling*`）或模糊名称；命中专辑自动展开整专；下载前打印合并去重的计划并确认
- **FLAC 优先封装** — 有 ffmpeg 时转 FLAC 并写入标题 / 艺人 / 专辑 / 曲目号 / 歌词元数据和内嵌封面；没有 ffmpeg 时保存原始 wav + sidecar 元数据（JSON / .lrc / cover.jpg）
- **断点续传** — 下载中的 `<file>.part` + 控制文件，中断后自动 Range 续传，原子落盘
- **网页控制台** — 浏览全库、搜索、一键 sync（实时进度）、在线播放（可拖进度条）、逐首下载、三格式导出
- **多格式导出** — 整个曲库可 dump 为 JSON / CSV / XML

## 安装

```bash
npx @gggxbbb/dumpsiren --help        # 免安装直接跑
# 或
npm install -g @gggxbbb/dumpsiren
```

要求 Node.js ≥ 20。FLAC 转换需要系统里有 ffmpeg（`--ffmpeg <path>` 显式指定或 PATH 自动检测）；没有也能用，自动回退到 wav + sidecar。

## 使用

```bash
# 同步元数据（约 5 秒，~900 首歌）
dumpsiren sync

# 检索
dumpsiren search 大决战
dumpsiren search "Sparkling" --json --limit 10

# 下载（CID / 多个目标 / 通配符 / 模糊名 / 整专）
dumpsiren download 125029                    # 单曲 CID
dumpsiren download 9371                      # 专辑 CID → 整专
dumpsiren download "Sparkling*" "大决战"      # 通配符 + 模糊，合并计划
dumpsiren download "大决战" -y               # 跳过确认
dumpsiren download "OST" --album --ffmpeg /usr/bin/ffmpeg

# 网页控制台（默认 127.0.0.1:7878）
dumpsiren serve

# 导出
dumpsiren dump --format json > library.json
dumpsiren dump --format csv --album 8928 --out ost.csv
```

下载的文件布局：

```
siren-library/
├── 奇象巡展OST/
│   ├── 01 - Sparkling Days.flac   # 或 .wav + .json/.lrc sidecar
│   └── cover.jpg
└── _singles/                      # 无专辑的歌
```

## 开发

```bash
pnpm install
pnpm build        # tsc → dist/
pnpm test         # vitest（93 个测试）
pnpm typecheck
```

设计文档：

- [`CONTEXT.md`](CONTEXT.md) — 领域词汇表（CID / Song / Album / Target）
- [`docs/adr/`](docs/adr/) — 架构决策记录（SQLite、全量刷新 sync、无构建前端、FLAC 优先管线）
- [`.scratch/dumpsiren/spec.md`](.scratch/dumpsiren/spec.md) — 完整规格（33 条 user story）

## 发版

版本号即触发器：打 tag 推送后，GitHub Actions 会自动构建、测试并发布到 npm（[publish.yml](.github/workflows/publish.yml)）：

```bash
pnpm version 0.1.1    # 改 package.json 版本号并打 v0.1.1 tag
git push --follow-tags
```

需要仓库 secret `NPM_TOKEN`（npmjs.com → Access Tokens → Granular Access Token，类型选 **Automation**，勾选 publish 权限）。

## License

[MIT](LICENSE)
