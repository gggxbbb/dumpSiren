import Table from "cli-table3";
import type { TableColumn } from "./index.js";
import type { Theme } from "./theme.js";

// 无边框:所有边框字符为空,列间用单个空格分隔(左右 padding 各 1 由库默认提供)。
const BORDERLESS_CHARS = {
  top: "",
  "top-mid": "",
  "top-left": "",
  "top-right": "",
  bottom: "",
  "bottom-mid": "",
  "bottom-left": "",
  "bottom-right": "",
  left: "",
  "left-mid": "",
  mid: "",
  "mid-mid": "",
  right: "",
  "right-mid": "",
  middle: " ",
} as const;

const PADDING_PER_COLUMN = 2; // cli-table3 默认 padding-left/right = 1
const MIN_CONTENT_WIDTH = 3;

/**
 * 显示宽度:CJK/全角按 2 列、组合符按 0 列,其余按 1 列。
 * 覆盖常见宽字符区间;cli-table3 内部用 string-width 做精确 padding,
 * 这里只为列宽预算分配提供一致的量纲,禁止用 string.length。
 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (
      (cp >= 0x0300 && cp <= 0x036f) // combining diacriticals
      || cp === 0x200b // zero-width space
    ) continue;
    width += isWide(cp) ? 2 : 1;
  }
  return width;
}

const isWide = (cp: number): boolean =>
  (cp >= 0x1100 && cp <= 0x115f) // Hangul Jamo
  || (cp >= 0x2e80 && cp <= 0x303e) // CJK Radicals .. CJK Symbols
  || (cp >= 0x3041 && cp <= 0x33ff) // Hiragana .. CJK Compatibility
  || (cp >= 0x3400 && cp <= 0x4dbf) // CJK Ext A
  || (cp >= 0x4e00 && cp <= 0x9fff) // CJK Unified
  || (cp >= 0xa000 && cp <= 0xa4cf) // Yi
  || (cp >= 0xac00 && cp <= 0xd7a3) // Hangul Syllables
  || (cp >= 0xf900 && cp <= 0xfaff) // CJK Compatibility Ideographs
  || (cp >= 0xfe30 && cp <= 0xfe4f) // CJK Compatibility Forms
  || (cp >= 0xff00 && cp <= 0xff60) // Fullwidth Forms
  || (cp >= 0xffe0 && cp <= 0xffe6) // Fullwidth signs
  || (cp >= 0x1f300 && cp <= 0x1f64f) // Emoji
  || (cp >= 0x20000 && cp <= 0x3fffd); // CJK Ext B+

const contentWidth = (text: string): number =>
  text.split("\n").reduce((max, line) => Math.max(max, displayWidth(line)), 0);

/**
 * 把各列内容宽度压进 `budget`(纯内容宽,不含 padding/分隔符)。
 * 等比收缩但不低于各列 floor(minWidth/header 不兜底),预算极端不足时按 floor 截断。
 */
const fitWidths = (natural: number[], floors: number[], budget: number): number[] => {
  const widths = natural.map((n, i) => Math.max(n, floors[i] ?? MIN_CONTENT_WIDTH));
  let excess = widths.reduce((a, b) => a + b, 0) - budget;
  // 逐轮从"超出 floor 最多"的列减 1,直到满足预算;列数/缩减量都很小,线性即可。
  while (excess > 0) {
    let victim = -1;
    let slack = 0;
    for (let i = 0; i < widths.length; i += 1) {
      const s = (widths[i] ?? 0) - (floors[i] ?? MIN_CONTENT_WIDTH);
      if (s > slack) {
        slack = s;
        victim = i;
      }
    }
    if (victim === -1) break; // 全部已在 floor,预算不可达,放弃(退化场景)
    widths[victim] = (widths[victim] ?? 0) - 1;
    excess -= 1;
  }
  return widths;
};

export interface RenderTableOptions { width: number; theme: Theme }

/** 渲染 borderless 表格;header bold;宽度超限时压缩列宽并换行,绝不溢出 `width`。 */
export function renderTable(columns: TableColumn[], rows: string[][], { width, theme }: RenderTableOptions): string {
  if (columns.length === 0) return "";
  const normalized = rows.map((row) =>
    columns.map((_, i) => row[i] ?? ""),
  );
  const natural = columns.map((column, i) =>
    Math.max(
      contentWidth(column.header),
      ...normalized.map((row) => contentWidth(row[i] ?? "")),
      MIN_CONTENT_WIDTH,
    ),
  );
  const floors = columns.map((column) => Math.max(column.minWidth ?? MIN_CONTENT_WIDTH, MIN_CONTENT_WIDTH));
  const budget = Math.max(width - (columns.length - 1) - PADDING_PER_COLUMN * columns.length, columns.length * MIN_CONTENT_WIDTH);
  const content = fitWidths(natural, floors, budget);

  const table = new Table({
    head: columns.map((column) => theme.heading(column.header)),
    colAligns: columns.map((column) => column.align ?? "left"),
    colWidths: content.map((w) => w + PADDING_PER_COLUMN),
    wordWrap: true,
    chars: BORDERLESS_CHARS,
    style: { head: [], border: [] }, // 颜色由 theme 统一控制,库自身不加色
  });
  for (const row of normalized) table.push(row);
  return table
    .toString()
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n");
}
