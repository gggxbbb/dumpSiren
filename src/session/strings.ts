/**
 * 会话应用全部中文 UI 文案,按用途分组集中管理。
 * 会话 UI 全中文;无人值守输出(--json 键名、给脚本的错误信息)保持英文,
 * 不在此表。
 */
export const STRINGS = {
  /** 应用级常量与视图标题。 */
  app: {
    title: "dumpSiren 音乐库",
    views: {
      library: "音乐库",
      search: "搜索",
      download: "下载",
    },
  },

  /** 主屏顶部状态条。 */
  statusBar: {
    /** 首次进入、尚未同步时显示。 */
    neverSynced: "尚未同步",
    /** 库统计:`歌曲 N 首 · 专辑 M 张`。 */
    summary: (songs: number, albums: number): string => `歌曲 ${songs} 首 · 专辑 ${albums} 张`,
    /** 上次同步时间:`上次同步 HH:MM`。 */
    lastSync: (when: string): string => `上次同步 ${when}`,
  },

  /** 会话内同步状态(主屏状态条的进度/结果)。 */
  sync: {
    phaseSongs: "歌曲",
    phaseAlbums: "专辑",
    /** 进度信息到达前的起始帧。 */
    starting: "同步中…",
    /** 状态条进度行:`同步中 歌曲 12/34`(phase 为 phaseSongs/phaseAlbums)。 */
    progress: (phase: string, fetched: number, total: number): string =>
      `同步中 ${phase} ${fetched}/${total}`,
    done: "同步完成",
    failed: "同步失败",
    failedDetail: (reason: string): string => `同步失败:${reason}`,
    /** Esc 关闭进度显示后、后台仍在收尾。 */
    background: "后台同步中",
    /** 首次无库时的同步入口提示。 */
    shortcut: "按 S 同步",
    /** 同步中的快捷键提示行。 */
    hint: "同步中:Esc 取消进度 · Ctrl-C 退出",
  },

  /** 主屏中部容器与未落位子视图的占位文案。 */
  main: {
    gridTitle: "专辑网格",
    detailTitle: "详情面板",
    gridPlaceholder: "网格组件将在后续版本提供",
    detailPlaceholder: "选中专辑显示曲目与下载",
    /** 未落位子视图(05/06/07)的提示屏。 */
    notImplemented: (title: string): string => `「${title}」视图将在后续版本提供`,
    backHint: "按 Esc 返回主屏",
  },

  /** 主屏底部操作栏。 */
  actionBar: {
    sync: "同步",
    search: "搜索",
    batchDownload: "批量下载",
    serve: "启动网页控制台",
    quit: "退出",
    /** 操作栏下方快捷键提示行。 */
    hint: "↑↓ 选择 · Enter 确认 · Esc 返回 · Ctrl-C 退出",
  },

  /** 主屏左栏专辑网格。 */
  grid: {
    /** 网格底部提示行。 */
    hint: "←→↑↓ 移动 · PgUp/PgDn 翻页 · Enter 选中 · Esc 返回",
    /** 翻页指示:`第 2 / 5 页`。 */
    pageIndicator: (page: number, total: number): string => `第 ${page} / ${total} 页`,
    /** 空库提示(首次进入未同步)。 */
    emptyLibrary: "库中还没有专辑,先同步一下再回来吧",
  },

  /** 主屏右栏详情面板(票 04)。 */
  detail: {
    /** 曲目行尾的下载状态标注。 */
    statusDownloaded: "已下载",
    statusDownloading: "下载中",
    statusFailed: "失败",
    /** 封面缺失占位。 */
    noCover: "无封面",
    /** 专辑无曲目。 */
    noTracks: "该专辑还没有曲目",
    /** 下载按钮:`下载选中 N 首`。 */
    downloadSelected: (count: number): string => `下载选中 ${count} 首`,
    /** 面板底部快捷键提示。 */
    hint: "↑↓ 选择 · 空格 多选 · A 全选 · N 全不选 · Enter 下载 · Esc 返回",
  },

  /** 搜索视图。 */
  search: {
    /** 输入框提示。 */
    prompt: "输入查询,Enter 搜索,Esc 返回:",
    emptyQuery: "请输入查询内容",
    /** 无结果提示,带查询词。 */
    noResults: (query: string): string => `没有找到与「${query}」相关的歌曲`,
    /** 结果总数:`共 N 首歌曲`。 */
    resultCount: (count: number): string => `共 ${count} 首歌曲`,
    /** 输入阶段提示行。 */
    inputHint: "Enter 搜索 · Esc 返回 · 支持中文输入(IME 上屏/粘贴)",
    /** 分组数:`分成 M 组`。 */
    groupCount: (count: number): string => `分成 ${count} 组`,
    /** 未归属专辑的散曲组头前缀。 */
    singlePrefix: "单曲",
    /** 命中字段标签:`(命中:歌手/专辑)`。 */
    hitBy: (fields: string): string => `(命中:${fields})`,
    /** 命中字段名。 */
    fieldName: "歌名",
    fieldArtist: "歌手",
    fieldAlbum: "专辑",
    /** 结果态导航提示行。 */
    hint: "↑↓ 选择 · Enter 详情 · 空格 多选 · D 下载选中 · Esc 返回",
    /** 已选曲目数(下载队列)。 */
    selectedCount: (count: number): string => `已选 ${count} 首`,
  },

  /** 下载流程:批量目标输入、确认面板、进度面板。 */
  download: {
    /** 批量下载目标输入提示(apt 风格)。 */
    targetPrompt: "输入下载目标(CID / 通配符 *? / 模糊名称,多个用空格分隔),Enter 解析,Esc 返回:",
    /** 单个 target 解析失败。 */
    targetError: (target: string): string => `无法解析目标「${target}」`,
    /** 解析结果为空(全部失败)。 */
    noTargets: "没有可下载的歌曲",
    /** 确认面板标题。 */
    confirmTitle: "确认下载",
    /** 确认面板说明,带解析出的歌曲数。 */
    confirmBody: (count: number): string => `已解析出 ${count} 首歌曲,可增减勾选后确认:`,
    selectAll: "全选",
    selectNone: "全不选",
    confirmDownload: "确认下载",
    cancel: "取消",
    /** 进度面板标题。 */
    progressTitle: "下载进度",
    /** 总进度条标签。 */
    totalProgress: "总进度",
    /** 逐曲状态:下载中(带百分比,总长为空时省略百分比)。 */
    downloading: (name: string, percent: string | null): string =>
      percent === null ? `下载中 ${name}` : `下载中 ${name} ${percent}`,
    converting: (name: string): string => `封装中 ${name}`,
    done: (name: string): string => `完成 ${name}`,
    failed: (name: string, reason: string): string => `失败 ${name}:${reason}`,
    retryFailed: "重试失败项",
    cancelRemaining: "取消剩余",
    back: "返回",
    /** 下载完成回到主屏的提示。 */
    finished: "下载完成",
    /** 无专辑歌曲在确认面板中的归组名。 */
    singlesGroup: "单曲",
    /** 确认面板选中计数:`已选择 N / M 首`。 */
    selectedCount: (n: number, total: number): string => `已选择 ${n} / ${total} 首`,
    /** 确认时一首未选。 */
    nothingSelected: "请至少勾选一首歌曲",
    /** 确认面板分组行:`[x] 专辑名 (3 首)`。 */
    groupRow: (selected: boolean, name: string, count: number): string =>
      `${selected ? "[x]" : "[ ]"} ${name} (${count} 首)`,
    /** 目标输入阶段底部提示。 */
    inputHint: "Enter 解析 · Esc 返回",
    /** 确认面板底部提示。 */
    confirmHint: "↑↓ 移动 · Space 增减 · A 全选 · N 全不选 · Enter 确认下载 · Esc 返回",
    /** 进度面板状态行。 */
    progressStatus: (done: number, total: number, downloading: number, failed: number): string =>
      `完成 ${done}/${total} · 进行中 ${downloading} · 失败 ${failed}`,
    /** 进度面板运行中底部提示。 */
    runningHint: "[C] 取消剩余 · [Esc] 返回",
    /** 进度面板运行结束(有失败)底部提示。 */
    idleHint: "[R] 重试失败项 · [Esc] 返回",
    /** 全部完成后、自动返回前的过渡提示。 */
    finishing: "下载完成,即将返回…",
    /** 失败归类名(进度面板失败汇总用)。 */
    failureKinds: {
      network: "网络",
      ffmpeg: "ffmpeg",
      fs: "文件",
      other: "其他",
    },
    /** 失败归类汇总:`失败 N 首:网络 2 · 其他 1`。 */
    failureSummary: (total: number, parts: string): string => `失败 ${total} 首:${parts}`,
  },

  /** 确认对话框。 */
  confirm: {
    /** 主屏 Esc → 退出确认。 */
    quitTitle: "确定退出 dumpSiren 吗?",
    quitYes: "退出",
    quitNo: "取消",
    /** 操作栏「启动网页控制台」确认。 */
    serveTitle: "启动网页控制台?",
    serveBody: "将退出会话并在后台启动服务,访问 http://127.0.0.1:7878",
    serveYes: "启动",
    serveNo: "取消",
    /** 下载发起时的 ffmpeg 双管齐下确认。 */
    ffmpegTitle: "未检测到 ffmpeg",
    ffmpegBody:
      "没有 ffmpeg 时无法把元数据嵌入音频,下载产物为 wav + sidecar(歌曲信息单独存放)。继续吗?",
    ffmpegYes: "继续",
    ffmpegNo: "取消",
  },

  /** 启动网页控制台(serve 会话动作,票 07)。 */
  serve: {
    /** 启动成功后打印的 URL 行。 */
    url: (url: string): string => `网页控制台已启动:${url} (Ctrl-C 停止)`,
    /** ffmpeg 可用时的提示。 */
    ffmpegNote: (ffmpeg: string): string => `FLAC 转换已启用(${ffmpeg})`,
    /** 无 ffmpeg 时的提示。 */
    noFfmpegNote: "未检测到 ffmpeg,下载产物为 wav + sidecar",
    /** 端口被占用时的报错。 */
    portBusy: (port: number): string => `端口 ${port} 已被占用,无法启动网页控制台`,
    /** 启动失败(端口以外的错误)。 */
    startFailed: (reason: string): string => `网页控制台启动失败:${reason}`,
  },

  /** 常驻警示条。 */
  warning: {
    /** 无 ffmpeg 时下载面板顶部常驻警示。 */
    noFfmpeg: "警告:未检测到 ffmpeg,下载产物为 wav + sidecar,歌曲元数据无法嵌入音频",
  },

  /** 错误信息(面向交互用户的会话错误)。 */
  error: {
    /** 非 TTY 进入会话的报错(配合退出码 1)。 */
    needTTY: "需要交互式终端",
    needTTYDetail:
      "请在有交互能力的终端中运行(例如 Windows Terminal / iTerm2 / GNOME Terminal),或用 --sync / --search-json 执行无人值守操作。",
    /** 会话内通用错误前缀。 */
    general: "发生错误",
  },

  /** 退出文案。 */
  exit: {
    bye: "已退出 dumpSiren,下次再见",
  },
} as const;

export type Strings = typeof STRINGS;
