import { describe, expect, it } from "vitest";
import {
  DEFAULT_CELL_METRICS,
  buildPage,
  computeLayout,
  displayWidthOf,
  displayWidthOfStr,
  moveSelection,
  pageCountFor,
  truncateByDisplayWidth,
  type AlbumGridItem,
  type GridLayout,
  type GridState,
} from "../../src/session/components/grid.logic.js";

function album(cid: string, name = `专辑 ${cid}`): AlbumGridItem {
  return { cid, name, artists: ["MSR"], coverUrl: null };
}

function albums(count: number): AlbumGridItem[] {
  return Array.from({ length: count }, (_, i) => album(`a${i}`));
}

/** 默认度量:cellWidth=14, cellHeight=10(cover 12×6 + 2 边框 + 名称 + 间隔)。 */
const LAYOUT: GridLayout = computeLayout({ width: 80, height: 40 }, DEFAULT_CELL_METRICS);

describe("computeLayout", () => {
  it("按格子宽高算出列/行/页容量", () => {
    const metrics = DEFAULT_CELL_METRICS;
    // cellWidth = 12+2 = 14, cellHeight = 6+2+1+1 = 10
    const layout = computeLayout({ width: 80, height: 40 }, metrics);
    expect(layout.cellWidth).toBe(14);
    expect(layout.cellHeight).toBe(10);
    expect(layout.columns).toBe(Math.floor(80 / 14));
    expect(layout.rows).toBe(Math.floor(40 / 10));
    expect(layout.pageSize).toBe(layout.columns * layout.rows);
  });

  it("视口小于一个格时至少 1 列 1 行", () => {
    const layout = computeLayout({ width: 3, height: 2 }, DEFAULT_CELL_METRICS);
    expect(layout.columns).toBe(1);
    expect(layout.rows).toBe(1);
    expect(layout.pageSize).toBe(1);
  });

  it("刚好整除时列数取整不含糊", () => {
    const layout = computeLayout({ width: 28, height: 20 }, DEFAULT_CELL_METRICS);
    expect(layout.columns).toBe(2);
    expect(layout.rows).toBe(2);
    expect(layout.pageSize).toBe(4);
  });
});

describe("pageCountFor", () => {
  it("空列表也算 1 页(显示空态)", () => {
    expect(pageCountFor(0, LAYOUT)).toBe(1);
  });

  it("整除与余数页", () => {
    const pageSize = LAYOUT.pageSize;
    expect(pageCountFor(pageSize, LAYOUT)).toBe(1);
    expect(pageCountFor(pageSize + 1, LAYOUT)).toBe(2);
    expect(pageCountFor(pageSize * 3, LAYOUT)).toBe(3);
  });
});

describe("buildPage", () => {
  it("第一页格子行优先排布,位置连续", () => {
    const items = albums(LAYOUT.pageSize + 3);
    const page = buildPage(items, LAYOUT, 0, 0);
    expect(page.page).toBe(0);
    expect(page.pageCount).toBe(2);
    expect(page.count).toBe(LAYOUT.pageSize);
    expect(page.needsPaging).toBe(true);
    expect(page.hasPrev).toBe(false);
    expect(page.hasNext).toBe(true);
    // 行优先:x = col*cellWidth, y = row*cellHeight
    expect(page.cells[0]).toMatchObject({ index: 0, x: 0, y: 0 });
    expect(page.cells[1]).toMatchObject({ index: 1, x: LAYOUT.cellWidth, y: 0 });
    expect(page.cells[LAYOUT.columns]).toMatchObject({
      index: LAYOUT.columns,
      x: 0,
      y: LAYOUT.cellHeight,
    });
  });

  it("末页部分填充,count 为剩余项", () => {
    const items = albums(LAYOUT.pageSize + 3);
    const page = buildPage(items, LAYOUT, 1, LAYOUT.pageSize);
    expect(page.count).toBe(3);
    expect(page.pageStart).toBe(LAYOUT.pageSize);
    expect(page.hasPrev).toBe(true);
    expect(page.hasNext).toBe(false);
  });

  it("选中项标记在格子上,越界页钳制", () => {
    const items = albums(10);
    const page = buildPage(items, LAYOUT, 99, 4);
    expect(page.page).toBe(0);
    expect(page.cells[4]?.selected).toBe(true);
    expect(page.cells.filter((c) => c.selected)).toHaveLength(1);
  });

  it("空列表:selectedIndex=-1,无格子", () => {
    const page = buildPage([], LAYOUT, 0, 0);
    expect(page.count).toBe(0);
    expect(page.cells).toHaveLength(0);
    expect(page.selectedIndex).toBe(-1);
    expect(page.needsPaging).toBe(false);
  });

  it("中文专辑名按显示宽度截断", () => {
    const longName = "这是一个非常非常长的中文专辑名称用于测试截断";
    const long = album("l", longName);
    const page = buildPage([long], LAYOUT, 0, 0);
    const name = page.cells[0]?.name ?? "";
    expect(displayWidthOfStr(name)).toBeLessThanOrEqual(LAYOUT.cellWidth - 2);
    // 截断了原名称(宽度恰好用尽时省略号放不下,可能无省略号)
    expect(name).not.toBe(longName);
    expect(name.startsWith("这是一个")).toBe(true);
  });
});

describe("moveSelection", () => {
  const pageSize = LAYOUT.pageSize;

  it("空列表任意方向保持 -1", () => {
    const state: GridState = { page: 0, selectedIndex: -1 };
    for (const dir of ["up", "down", "left", "right", "pageUp", "pageDown"] as const) {
      expect(moveSelection(state, dir, [], LAYOUT)).toEqual({ page: 0, selectedIndex: -1 });
    }
  });

  it("左右在同页行内移动,行首/行尾自然换行", () => {
    const items = albums(pageSize);
    // 第 0 行第 1 格 → 左 → 第 0 行第 0 格
    expect(moveSelection({ page: 0, selectedIndex: 1 }, "left", items, LAYOUT)).toEqual({
      page: 0,
      selectedIndex: 0,
    });
    // 第 1 行行首 → 左 → 第 0 行行尾
    expect(moveSelection({ page: 0, selectedIndex: LAYOUT.columns }, "left", items, LAYOUT)).toEqual({
      page: 0,
      selectedIndex: LAYOUT.columns - 1,
    });
    // 行尾 → 右 → 下一行行首
    expect(moveSelection({ page: 0, selectedIndex: LAYOUT.columns - 1 }, "right", items, LAYOUT)).toEqual({
      page: 0,
      selectedIndex: LAYOUT.columns,
    });
  });

  it("上下保持列,顶部/底部钳制", () => {
    const items = albums(pageSize);
    expect(moveSelection({ page: 0, selectedIndex: LAYOUT.columns + 2 }, "up", items, LAYOUT)).toEqual({
      page: 0,
      selectedIndex: 2,
    });
    // 首行上移不动
    expect(moveSelection({ page: 0, selectedIndex: 2 }, "up", items, LAYOUT)).toEqual({
      page: 0,
      selectedIndex: 2,
    });
    // 末行下移不动
    const lastIndex = pageSize - 1;
    expect(moveSelection({ page: 0, selectedIndex: lastIndex }, "down", items, LAYOUT)).toEqual({
      page: 0,
      selectedIndex: lastIndex,
    });
  });

  it("右到本页末尾 → 下一页第一格", () => {
    const items = albums(pageSize + 5);
    const lastOfPage = pageSize - 1;
    const next = moveSelection({ page: 0, selectedIndex: lastOfPage }, "right", items, LAYOUT);
    expect(next.page).toBe(1);
    expect(next.selectedIndex).toBe(pageSize);
  });

  it("左到页首 → 上一页最后一格(部分页钳到末项)", () => {
    const items = albums(pageSize + 3);
    const next = moveSelection({ page: 1, selectedIndex: pageSize }, "left", items, LAYOUT);
    expect(next.page).toBe(0);
    expect(next.selectedIndex).toBe(pageSize - 1);
  });

  it("首行上移 → 上一页同列", () => {
    const items = albums(pageSize + 5);
    const next = moveSelection({ page: 1, selectedIndex: pageSize + 2 }, "up", items, LAYOUT);
    expect(next.page).toBe(0);
    expect(next.selectedIndex).toBe(2);
  });

  it("末行下移 → 下一页同列;下一页不满时钳到末项", () => {
    const items = albums(pageSize + 3);
    // 第 0 页最后一行,列 2 → 第 1 页列 2(共 3 项,存在)
    const lastRowStart = pageSize - LAYOUT.columns;
    const next = moveSelection({ page: 0, selectedIndex: lastRowStart + 2 }, "down", items, LAYOUT);
    expect(next.page).toBe(1);
    expect(next.selectedIndex).toBe(pageSize + 2);

    // 下一页只有 3 项(列 0-2),末行列 4 下移 → 钳到末项
    const next2 = moveSelection({ page: 0, selectedIndex: lastRowStart + 4 }, "down", items, LAYOUT);
    expect(next2.page).toBe(1);
    expect(next2.selectedIndex).toBe(items.length - 1);
  });

  it("pageUp/pageDown 翻页并落页首,边界不动", () => {
    const items = albums(pageSize * 3);
    expect(moveSelection({ page: 1, selectedIndex: pageSize + 5 }, "pageDown", items, LAYOUT)).toEqual({
      page: 2,
      selectedIndex: pageSize * 2,
    });
    expect(moveSelection({ page: 1, selectedIndex: pageSize + 5 }, "pageUp", items, LAYOUT)).toEqual({
      page: 0,
      selectedIndex: 0,
    });
    expect(moveSelection({ page: 0, selectedIndex: 0 }, "pageUp", items, LAYOUT)).toEqual({
      page: 0,
      selectedIndex: 0,
    });
    expect(moveSelection({ page: 2, selectedIndex: pageSize * 2 }, "pageDown", items, LAYOUT)).toEqual({
      page: 2,
      selectedIndex: pageSize * 2,
    });
  });

  it("部分页上不会把选中移出列表", () => {
    const items = albums(pageSize + 1);
    const last = moveSelection({ page: 1, selectedIndex: pageSize }, "right", items, LAYOUT);
    expect(last).toEqual({ page: 1, selectedIndex: pageSize });
    const down = moveSelection({ page: 1, selectedIndex: pageSize }, "down", items, LAYOUT);
    expect(down).toEqual({ page: 1, selectedIndex: pageSize });
  });
});

describe("displayWidth / truncate", () => {
  it("CJK 全角占 2,ASCII 占 1,控制字符占 0", () => {
    expect(displayWidthOf("A")).toBe(1);
    expect(displayWidthOf("专")).toBe(2);
    expect(displayWidthOf("♪")).toBe(1);
    expect(displayWidthOf("\t")).toBe(0);
    expect(displayWidthOfStr("专辑ABC")).toBe(2 * 2 + 3);
  });

  it("不超宽原样返回,超宽截断补省略号", () => {
    expect(truncateByDisplayWidth("abc", 5)).toBe("abc");
    expect(truncateByDisplayWidth("中文专辑", 5)).toBe("中文…");
    expect(truncateByDisplayWidth("abcdef", 4)).toBe("abcd");
    // 恰好在全角字符处超出:留 1 宽给省略号
    expect(truncateByDisplayWidth("中文", 3)).toBe("中…");
    expect(truncateByDisplayWidth("x", 0)).toBe("");
  });
});
