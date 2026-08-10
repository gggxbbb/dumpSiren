# interactive-session — Spec

Status: ready-for-agent

## Problem Statement

现有 CLI 是"命令+参数"模型(`dumpsiren sync/search/download/dump/serve`),在 npx 场景下参数串过长、心智负担重;clack 交互层(分支 `feat/clack-interactive`)证明了方向但仍是"命令+补参数"的折中。用户裁定:**抛弃命令式交互,重设计为全交互式会话应用**,不保留前向兼容。终端基础设施统一到 **terminal-kit**(单一抽象:UI/输入/输出/图片/能力检测)。

## 核心原则(用户定稿)

1. **会话式应用**:`npx dumpsiren` 启动进入"音乐库"主屏,所有操作从主屏导航进入,无命令概念。
2. **terminal-kit 是唯一终端抽象层**:项目代码不再直接写终端 escape、不做协议检测、不维护独立图片渲染器;业务层只表达"渲染什么"。非 TTY 路径(见最小无人值守面)不经过 terminal-kit 交互。
3. **中文 UI**:会话 UI 全中文;无人值守输出(`--json` 键名)保持英文/机器可读。
4. **不保留前向兼容**:旧命令/flag 契约全部作废(除下面最小无人值守面)。
5. **通配批量下载保留**:apt 风格 target(CID / glob `*?` / 模糊匹配,专辑展开)是下载能力核心。

## Solution

### 入口与旁路(全局 flag 形态)

- `dumpsiren`(无 flag)→ 进入会话应用(主屏)。
- `dumpsiren --sync` → 无人值守同步:同步完退出(非交互)。
- `dumpsiren --search-json "query"` → 纯 JSON 输出搜索结果后退出。
- 任何非 TTY / 管道环境调用以上旁路:行为不变;非 TTY 调用无 flag 的 `dumpsiren` → 报错提示需终端。
- 下载/导出等不再有 CLI 直出(全部经会话或 serve API)。

### 主屏(全屏模式,左右分栏)

- **顶部状态条**:库状态(歌曲数/专辑数/上次同步时间)+ 当前视图标题。
- **左 2/3 — 专辑网格**:封面缩略图(terminal-kit drawImage)+ 专辑名,方向键浏览,分页。搜索/过滤时网格即时反映。
- **右 1/3 — 详情面板**:当前选中专辑的封面大图 + 曲目列表(可多选)+ 下载按钮;曲目行显示下载状态(已下载/下载中/失败)。
- **底部操作栏**:同步 / 搜索 / 批量下载 / 启动网页控制台 / 退出。
- Esc 逐级返回(子视图→主屏),主屏 Esc→退出确认;Ctrl-C 任意视图立即干净退出(还原终端状态/停 spinner/存中间态;下载中退出由 .part 续传保证)。
- 首次进入无库:状态条提示"尚未同步",操作栏同步即首次同步。

### 同步(会话内同步+状态条)

- 主屏操作栏「同步」触发;terminal-kit 进度条,可中断;完成后刷新网格与状态条。
- 同步中不锁死主屏(进度在状态条区域,可继续浏览或退出)。
- 无人值守 `--sync` 为旁路(独立实现,复用同一 sync 内核)。

### 搜索(独立搜索视图)

- 主屏操作栏「搜索」→ 独立视图:输入查询 → 结果按专辑分组展示(组头:封面+专辑名;组内曲目),从结果可发起下载/进入详情。
- `--search-json "query"` 旁路输出机器可读 JSON(复用同一搜索内核)。

### 下载

- **详情面板内多选**曲目 → 「下载选中」发起;或
- **操作栏「批量下载」**:text 输入 apt 风格 target(CID / glob / 模糊,可多个)→ 解析展开(复用现有 resolveTargets 内核)→ **确认面板**(专辑分组多选,默认全选,可增减)→ 确认后下载。
- 下载进入**全屏进度面板**:总进度条 + 逐曲列表(下载中 x% / 封装中 / 完成 / 失败+原因)+ 底部操作(重试失败项 / 取消剩余 / 返回)。下载完自动回主屏并刷新曲目状态。
- 失败项重试:面板内「重试失败项」,循环至无失败或用户放弃。
- ffmpeg 门槛**双管齐下**:下载动作发起时弹确认(无 ffmpeg 则元数据无法嵌入音频,产物为 wav+sidecar,继续/取消);下载面板顶部无 ffmpeg 时常驻警示条。
- 通配批量大批量(几十上百首):进度面板滚动处理,不刷屏崩溃。

### 网页控制台(serve 保留,作为会话动作)

- 操作栏「启动网页控制台」→ 确认 → 退出会话并后台启动 server,打印 URL(http://127.0.0.1:7878)。
- 复用现有 serve 实现(server.ts 不动,仅入口接线)。

### terminal-kit 基础设施

- 依赖:`terminal-kit@3.1.4`(已在 node_modules,验证:lib/ 有 image.js / document / ScreenBufferHD / progressBar / gridMenu / singleColumnMenu / inputField / yesOrNo;无内置 types → 需 `@types/terminal-kit`;图片加载走 get-pixels 解码)。
- ESM 集成:包是 `"type":"module"`,terminal-kit 是 CJS → 用 default import interop;类型用 @types/terminal-kit(验证覆盖度,不足处手写最小 d.ts)。
- 图片渲染:主屏网格缩略图 + 详情大图 + 搜索组头,全部经 terminal-kit drawImage(能力检测与协议选择由库内部完成)。**删除自研多协议渲染器**(kitty/iterm2/sixel 手写序列、detectRenderer、renderCoverImage 全部移除)。
- 动态 UI(spinner/进度/光标/输入)全部 terminal-kit,不混用 console.log/process.stdout.write。
- 网格组件:基于 ScreenBufferHD 自绘(或 document 模型的 gridMenu 扩展),方向键/分页/选中态。
- 退出清理:还原终端(隐藏光标/raw mode/alternate screen 全部复位)。

### 保留的业务内核(不重写)

- sync 全量刷新、SQLite 存储、FTS 搜索、resolveTargets(apt target 解析)、downloader(.part 续传/ffmpeg 封装/sidecar/封面)、dump 渲染、serve 服务——全部复用,只换交互壳。

## 冻结契约(跨票据)

- 复用内核导出:`runSync(api, store, onProgress)`、`store.search(q, limit)`、`resolveTargets(store, targets, {scope})`、`downloadSongs(songs, opts)`(含 onSongEvent)、`buildServer(...)`——签名以 src/types.ts 为准,交互层只调用不修改。
- 新模块 `src/session/`:
  - `app.ts` — 会话入口/主循环/视图路由(Esc/Ctrl-C/退出)
  - `views/main.ts` — 主屏(网格+详情+状态条+操作栏)
  - `views/search.ts` — 搜索视图
  - `views/download.ts` — 批量下载入口+确认面板+进度面板
  - `components/` — 网格、详情面板、进度条、分组多选、警示条(terminal-kit 之上的薄封装)
  - `headless.ts` — `--sync` / `--search-json` 旁路
- 中文文案集中 `src/session/strings.ts`。

## 实施票据划分(依赖顺序)

- 01 基础设施:依赖安装 + ESM/CJS interop + types 验证 + 终端状态管理(进入/退出/还原)+ 中文文案表
- 02 主屏骨架:fullscreen + 布局 + 状态条 + 操作栏 + Esc/Ctrl-C 退出语义(先无网格)
- 03 专辑网格组件:ScreenBufferHD 网格 + 封面缩略图 + 分页 + 选中态
- 04 详情面板:封面大图 + 曲目列表 + 多选 + 下载按钮 + 曲目状态
- 05 搜索视图:输入 + 专辑分组结果 + 发起下载/进详情
- 06 下载流程:批量入口(target 输入 + 确认面板)+ 进度面板 + 重试 + ffmpeg 双管齐下
- 07 serve 会话动作 + 无人值守旁路(--sync / --search-json)+ 整合冒烟
- 依赖边:02→01;03→02;04→03;05→02,03;06→04,05,01;07→06

## 测试与验证

- 组件级:网格选中/分页、分组多选、状态条刷新(纯逻辑部分单测)。
- 内核不变:现有测试套件(177 测试)保持全绿。
- 会话级:pty 冒烟(hub pty)逐视图驱动;真终端(Windows Terminal)截图验证网格/详情/封面渲染。
- 删除验证:`grep` 无 clack/@clack/prompts/sixel/自研 escape 残留。

## Out of Scope

- 旧 CLI 命令兼容(全部作废)。
- 桌面通知 / 后台常驻 / 多用户。
- 移动端 / 无障碍(终端 UI 本身)。
- 播放器(在线播放/本地播放)——库只下载不播放。
