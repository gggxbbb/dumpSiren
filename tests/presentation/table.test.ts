import { describe, expect, it } from "vitest";
import { displayWidth, renderTable } from "../../src/cli/presentation/table.js";
import { createTheme } from "../../src/cli/presentation/theme.js";
import type { TableColumn } from "../../src/cli/presentation/index.js";

const plain = createTheme(false);
const columns: TableColumn[] = [{ header: "CID" }, { header: "TITLE" }, { header: "ARTIST" }];

/** 子串在渲染行中的显示列位置(按 displayWidth 计,而非 string index)。 */
const displayColumnOf = (line: string, needle: string): number =>
  displayWidth(line.slice(0, line.indexOf(needle)));

describe("renderTable", () => {
  it("renders borderless rows with the header first", () => {
    const text = renderTable(columns, [["1", "Sparkling Justice", "MSR"]], { width: 80, theme: plain });
    const lines = text.split("\n");
    expect(lines[0]).toContain("CID");
    expect(lines[0]).toContain("TITLE");
    expect(lines[0]).toContain("ARTIST");
    expect(lines[1]).toContain("Sparkling Justice");
    expect(text).not.toContain("│");
    expect(text).not.toContain("┌");
  });

  it("keeps CJK content aligned: every column starts at the same display column in each row", () => {
    const text = renderTable(
      columns,
      [
        ["1", "大决战终章", "塞壬唱片-MSR"],
        ["2", "Sparkling Justice", "MSR"],
        ["3", "毛茸茸大决战！", "Obadiah Brown-Beach"],
      ],
      { width: 80, theme: plain },
    );
    const lines = text.split("\n");
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(displayWidth(line)).toBeLessThanOrEqual(80);
    const titleCol = displayColumnOf(lines[0] ?? "", "TITLE");
    const artistCol = displayColumnOf(lines[0] ?? "", "ARTIST");
    expect(displayColumnOf(lines[1] ?? "", "大决战终章")).toBe(titleCol);
    expect(displayColumnOf(lines[2] ?? "", "Sparkling Justice")).toBe(titleCol);
    expect(displayColumnOf(lines[3] ?? "", "毛茸茸大决战！")).toBe(titleCol);
    expect(displayColumnOf(lines[1] ?? "", "塞壬唱片-MSR")).toBe(artistCol);
    expect(displayColumnOf(lines[2] ?? "", "MSR")).toBe(artistCol);
    expect(displayColumnOf(lines[3] ?? "", "Obadiah Brown-Beach")).toBe(artistCol);
  });

  it("wraps a long title instead of overflowing 80 columns", () => {
    const longTitle = "a very long title that would overflow an eighty column terminal if it were not wrapped";
    const text = renderTable(columns, [["1", longTitle, "MSR"]], { width: 80, theme: plain });
    const lines = text.split("\n");
    expect(lines.length).toBeGreaterThan(2); // 换行了
    for (const line of lines) expect(displayWidth(line)).toBeLessThanOrEqual(80);
    for (const word of longTitle.split(" ")) {
      expect(lines.some((line) => line.includes(word))).toBe(true);
    }
  });

  it("compresses into a narrow terminal (30 cols) without overflow", () => {
    const text = renderTable(
      columns,
      [
        ["1", "大决战终章", "塞壬唱片-MSR"],
        ["2", "Sparkling Justice", "MSR"],
      ],
      { width: 30, theme: plain },
    );
    for (const line of text.split("\n")) expect(displayWidth(line)).toBeLessThanOrEqual(30);
    expect(text).toContain("CID");
  });

  it("respects minWidth floors when shrinking", () => {
    const text = renderTable(
      [{ header: "CID", minWidth: 8 }, { header: "TITLE" }, { header: "ARTIST" }],
      [["1", "大决战终章", "塞壬唱片-MSR"]],
      { width: 40, theme: plain },
    );
    for (const line of text.split("\n")) expect(displayWidth(line)).toBeLessThanOrEqual(40);
    // CID 列内容宽被 floor 到 8:布局 = 1(pad) + 8(content) + 1(pad) + 1(middle) + 1(pad) → TITLE 从第 12 列开始
    expect(displayColumnOf(text.split("\n")[0] ?? "", "TITLE")).toBe(12);
  });

  it("applies right alignment for align:'right' columns", () => {
    const text = renderTable(
      [{ header: "TITLE" }, { header: "SIZE", align: "right" }],
      [["abc", "12 MB"], ["longer title", "3 MB"]],
      { width: 60, theme: plain },
    );
    const lines = text.split("\n");
    const sizeCol = displayColumnOf(lines[0] ?? "", "SIZE");
    // 右对齐:"12 MB"/"3 MB" 的右缘与 "SIZE" 右缘对齐
    expect(displayColumnOf(lines[1] ?? "", "12 MB") + displayWidth("12 MB")).toBe(sizeCol + displayWidth("SIZE"));
    expect(displayColumnOf(lines[2] ?? "", "3 MB") + displayWidth("3 MB")).toBe(sizeCol + displayWidth("SIZE"));
  });

  it("renders header bold via theme but adds no ANSI when color is off", () => {
    const colored = renderTable(columns, [["1", "x", "y"]], { width: 80, theme: createTheme(true) });
    expect(colored).toContain("\u001b[");
    const plainText = renderTable(columns, [["1", "x", "y"]], { width: 80, theme: plain });
    expect(plainText).not.toContain("\u001b[");
  });

  it("returns an empty string for zero columns", () => {
    expect(renderTable([], [], { width: 80, theme: plain })).toBe("");
  });
});
