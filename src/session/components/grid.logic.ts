/**
 * 专辑网格纯逻辑:布局计算、分页、选中移动、可见格子。
 *
 * 不依赖 terminal-kit / Node,可单测。组件(grid.ts)只做渲染与输入,
 * 所有几何与状态迁移决策都在这层。
 */

/** 网格里一张专辑的最小数据形态。 */
export interface AlbumGridItem {
  cid: string;
  name: string;
  artists: readonly string[];
  /** 封面 URL;null = 缺图(占位)。 */
  coverUrl: string | null;
}

/** 网格视口(终端格子数)。 */
export interface GridViewport {
  width: number;
  height: number;
}

/** 单个格子的几何(终端格子数)。 */
export interface GridCellMetrics {
  /** 封面缩略图宽(不含边框)。 */
  coverWidth: number;
  /** 封面缩略图高(不含名称行与边框)。 */
  coverHeight: number;
  /** 封面盒边框宽(选中高亮)。 */
  border: number;
  /** 专辑名行数。 */
  nameLines: number;
  /** 封面盒与名称行之间的空行数。 */
  gap: number;
}

export const DEFAULT_CELL_METRICS: GridCellMetrics = {
  coverWidth: 12,
  coverHeight: 6,
  border: 1,
  nameLines: 1,
  gap: 1,
};

export interface GridLayout {
  columns: number;
  rows: number;
  pageSize: number;
  cellWidth: number;
  cellHeight: number;
}

/** 页内一个格子的完整信息。 */
export interface GridCell {
  /** 专辑在总列表中的绝对下标。 */
  index: number;
  item: AlbumGridItem;
  /** 格子左上角 x(视口内格子)。 */
  x: number;
  /** 格子左上角 y(视口内格子)。 */
  y: number;
  selected: boolean;
  /** 按显示宽度截断后的专辑名。 */
  name: string;
}

/** 一页的完整渲染输入。 */
export interface GridPage {
  /** 当前页号,从 0 起。 */
  page: number;
  /** 总页数(至少 1)。 */
  pageCount: number;
  /** 本页第一个专辑的绝对下标。 */
  pageStart: number;
  /** 本页专辑数。 */
  count: number;
  /** 本页所有格子(行优先)。 */
  cells: GridCell[];
  /** 是否多页(>1 页)。 */
  needsPaging: boolean;
  /** 当前选中专辑的绝对下标;列表为空时为 -1。 */
  selectedIndex: number;
  hasPrev: boolean;
  hasNext: boolean;
}

/** 网格会话状态(页 + 选中)。 */
export interface GridState {
  page: number;
  /** 选中专辑绝对下标;-1 = 空列表。 */
  selectedIndex: number;
}

export type MoveDirection =
  | "up"
  | "down"
  | "left"
  | "right"
  | "pageUp"
  | "pageDown";

/**
 * 视口 + 格子度量 → 布局。至少 1 列 1 行,页容量 = 列 × 行。
 */
export function computeLayout(
  viewport: GridViewport,
  metrics: GridCellMetrics = DEFAULT_CELL_METRICS,
): GridLayout {
  const cellWidth = metrics.coverWidth + metrics.border * 2;
  const cellHeight =
    metrics.coverHeight + metrics.border * 2 + metrics.nameLines + metrics.gap;
  const columns = Math.max(1, Math.floor(viewport.width / cellWidth));
  const rows = Math.max(1, Math.floor(viewport.height / cellHeight));
  return {
    columns,
    rows,
    pageSize: columns * rows,
    cellWidth,
    cellHeight,
  };
}

/** 专辑总数 → 页数(空列表也是 1 页,便于显示空态)。 */
export function pageCountFor(itemCount: number, layout: GridLayout): number {
  if (itemCount <= 0) return 1;
  return Math.ceil(itemCount / layout.pageSize);
}

/** 初始状态:第 0 页,选中第一项。 */
export function initialGridState(): GridState {
  return { page: 0, selectedIndex: 0 };
}

/**
 * 移动选中。边界语义:
 * - 行内左右移动;行首再左 → 上一行行尾;行尾再右 → 下一行行首。
 * - 页面左上角再左 / 上 → 上一页;页面右下角再右 / 下 → 下一页(同位钳制)。
 * - 上下移动保持列;行内翻页方向:右到本页末尾且还有后续 → 下一页第一格,
 *   左到本页首格且还有前页 → 上一页最后一格。
 * - 空列表 → { page: 0, selectedIndex: -1 }。
 */
export function moveSelection(
  state: GridState,
  dir: MoveDirection,
  items: readonly AlbumGridItem[],
  layout: GridLayout,
): GridState {
  if (items.length === 0) return { page: 0, selectedIndex: -1 };
  const pageCount = pageCountFor(items.length, layout);
  const page = Math.min(Math.max(state.page, 0), pageCount - 1);
  const { columns, rows, pageSize } = layout;
  const pageStart = page * pageSize;
  const pageEnd = Math.min(pageStart + pageSize, items.length);
  let index = Math.min(Math.max(state.selectedIndex, 0), items.length - 1);
  let nextPage = page;

  switch (dir) {
    case "left": {
      if (index > pageStart) {
        index -= 1;
      } else if (page > 0) {
        // 页首 → 上一页最后一格(部分页时钳到末项)
        nextPage = page - 1;
        index = Math.min((page - 1) * pageSize + pageSize - 1, items.length - 1);
      }
      break;
    }
    case "right": {
      if (index + 1 < pageEnd) {
        index += 1;
      } else if (index + 1 < items.length) {
        // 本页末尾 → 下一页第一格
        nextPage = page + 1;
        index = (page + 1) * pageSize;
      }
      break;
    }
    case "up": {
      if (index - columns >= pageStart) {
        index -= columns;
      } else if (page > 0) {
        // 首行 → 上一页同列(上一页总是满页)
        nextPage = page - 1;
        index = (page - 1) * pageSize + ((index - pageStart) % columns);
      }
      break;
    }
    case "down": {
      if (index + columns < pageEnd) {
        index += columns;
      } else if (page < pageCount - 1) {
        // 末行 → 下一页同列(下一页可能不满,钳到末项)
        nextPage = page + 1;
        index = Math.min(
          (page + 1) * pageSize + ((index - pageStart) % columns),
          items.length - 1,
        );
      }
      break;
    }
    case "pageUp": {
      if (page > 0) {
        nextPage = page - 1;
        index = (page - 1) * pageSize;
      }
      break;
    }
    case "pageDown": {
      if (page < pageCount - 1) {
        nextPage = page + 1;
        index = (page + 1) * pageSize;
      }
      break;
    }
  }

  return { page: nextPage, selectedIndex: index };
}

/**
 * 构建某一页的全部格子。`selectedIndex` 与本页不一致时,仅本页内的格子会被
 * 标记为选中(调用方应保证二者一致)。
 */
export function buildPage(
  items: readonly AlbumGridItem[],
  layout: GridLayout,
  page: number,
  selectedIndex: number,
): GridPage {
  const pageCount = pageCountFor(items.length, layout);
  const clampedPage = Math.min(Math.max(page, 0), pageCount - 1);
  const pageStart = clampedPage * layout.pageSize;
  const pageEnd = Math.min(pageStart + layout.pageSize, items.length);
  const nameWidth = Math.max(1, layout.cellWidth - 2);

  const cells: GridCell[] = [];
  for (let i = pageStart; i < pageEnd; i++) {
    const item = items[i];
    if (item === undefined) continue;
    const offset = i - pageStart;
    const col = offset % layout.columns;
    const row = Math.floor(offset / layout.columns);
    cells.push({
      index: i,
      item,
      x: col * layout.cellWidth,
      y: row * layout.cellHeight,
      selected: i === selectedIndex,
      name: truncateByDisplayWidth(item.name, nameWidth),
    });
  }

  const selected =
    items.length === 0 ? -1 : Math.min(Math.max(selectedIndex, 0), items.length - 1);

  return {
    page: clampedPage,
    pageCount,
    pageStart,
    count: pageEnd - pageStart,
    cells,
    needsPaging: pageCount > 1,
    selectedIndex: selected,
    hasPrev: clampedPage > 0,
    hasNext: clampedPage < pageCount - 1,
  };
}

/**
 * 估算单个字符的终端显示宽度:CJK/全角按 2,控制字符按 0,其余按 1。
 * 近似 wcwidth,覆盖本项目的中文专辑名场景。
 */
export function displayWidthOf(ch: string): number {
  const code = ch.codePointAt(0);
  if (code === undefined) return 0;
  if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0;
  if (
    (code >= 0x1100 && code <= 0x115f) || // Hangul Jamo
    (code >= 0x2e80 && code <= 0xa4cf) || // CJK 部首..彝文
    (code >= 0xac00 && code <= 0xd7a3) || // Hangul 音节
    (code >= 0xf900 && code <= 0xfaff) || // CJK 兼容表意
    (code >= 0xfe30 && code <= 0xfe4f) || // CJK 兼容形式
    (code >= 0xff00 && code <= 0xff60) || // 全角形式
    (code >= 0xffe0 && code <= 0xffe6) || // 全角符号
    (code >= 0x1f300 && code <= 0x1faff) || // emoji 等(近似)
    (code >= 0x20000 && code <= 0x3fffd) // CJK 扩展 B 起
  ) {
    return 2;
  }
  return 1;
}

/** 字符串的终端显示宽度。 */
export function displayWidthOfStr(str: string): number {
  let width = 0;
  for (const ch of str) width += displayWidthOf(ch);
  return width;
}

/**
 * 按显示宽度截断;超宽时在截断处补一个省略号(占 1 宽)。
 * maxWidth <= 0 → 空串。
 */
export function truncateByDisplayWidth(str: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  let width = 0;
  let out = "";
  for (const ch of str) {
    const w = displayWidthOf(ch);
    if (width + w > maxWidth) {
      if (width + 1 <= maxWidth) out += "…";
      return out;
    }
    out += ch;
    width += w;
  }
  return out;
}
