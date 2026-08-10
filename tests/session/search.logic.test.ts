import { describe, expect, it } from "vitest";
import type { SearchHit } from "../../src/types.js";
import {
  annotateHit,
  buildSearchResult,
  normalizeQuery,
  type SearchGroup,
  type SearchResult,
} from "../../src/session/views/search.logic.js";

/** 构造一条 FTS 命中(rank 越大越靠前,测试里按输入顺序即排名)。 */
function hit(
  cid: string,
  name: string,
  albumCid: string | null,
  albumName: string | null,
  artists: string[] = ["MSR"],
  rank = 0,
): SearchHit {
  return {
    cid,
    name,
    artists,
    albumCid,
    albumName,
    trackNumber: 1,
    sourceUrl: null,
    lyricUrl: null,
    hasMv: false,
    rank,
  };
}

/** 断言组头基础信息。 */
function expectGroup(
  result: SearchResult,
  index: number,
  expected: { albumCid: string | null; albumName: string; coverUrl: string | null },
): SearchGroup {
  const group = result.groups[index];
  expect(group, `groups[${index}] 存在`).toBeDefined();
  if (group === undefined) throw new Error("unreachable");
  expect(group.albumCid).toBe(expected.albumCid);
  expect(group.albumName).toBe(expected.albumName);
  expect(group.coverUrl).toBe(expected.coverUrl);
  return group;
}

describe("normalizeQuery", () => {
  it("去首尾空白", () => {
    expect(normalizeQuery("  测试  ")).toBe("测试");
    expect(normalizeQuery("\t\r\n")).toBe("");
  });
});

describe("annotateHit", () => {
  it("歌名命中标注 name", () => {
    const a = annotateHit(hit("s1", "霜星之歌", "a1", "罗德岛"), "霜星");
    expect(a.hitFields).toContain("name");
    expect(a.hitFields).not.toContain("artists");
    expect(a.hitFields).not.toContain("albumName");
  });

  it("艺术家命中标注 artists,不区分大小写", () => {
    const a = annotateHit(hit("s1", "Requiem", "a1", "阿尔法", ["Winter"]), "winter");
    expect(a.hitFields).toEqual(["artists"]);
  });

  it("专辑名命中标注 albumName;albumName 为 null 时不参与", () => {
    const a = annotateHit(hit("s1", "曲", "a1", "星海回响"), "星海");
    expect(a.hitFields).toContain("albumName");
    expect(a.hitFields).not.toContain("name");
    const b = annotateHit(hit("s2", "曲", null, null), "星海");
    expect(b.hitFields).toEqual([]);
  });

  it("多字段同时命中时全部标注", () => {
    const a = annotateHit(hit("s1", "晨光", "a1", "晨光集", ["晨光"]), "晨光");
    expect([...a.hitFields].sort()).toEqual(["albumName", "artists", "name"]);
  });

  it("空查询词不标注任何字段", () => {
    const a = annotateHit(hit("s1", "晨光", "a1", "晨光集"), "   ");
    expect(a.hitFields).toEqual([]);
  });

  it("不改变原始命中字段", () => {
    const raw = hit("s1", "晨光", "a1", "晨光集");
    const a = annotateHit(raw, "晨光");
    expect(a.cid).toBe("s1");
    expect(a.rank).toBe(0);
    expect(a.hitFields).toContain("name");
  });
});

describe("buildSearchResult 分组", () => {
  it("按专辑分组,组顺序 = 命中首次出现顺序", () => {
    const hits = [
      hit("s1", "晨光", "a1", "浮生听风"),
      hit("s2", "暮色", "a1", "浮生听风"),
      hit("s3", "极夜", "a2", "星海回响"),
    ];
    const result = buildSearchResult(hits, "风");
    expect(result.total).toBe(3);
    expect(result.groupCount).toBe(2);
    expect(result.groups.map((g) => g.albumCid)).toEqual(["a1", "a2"]);
    expectGroup(result, 0, { albumCid: "a1", albumName: "浮生听风", coverUrl: null });
    expectGroup(result, 1, { albumCid: "a2", albumName: "星海回响", coverUrl: null });
  });

  it("组内曲目保持 FTS 排名顺序(输入顺序)", () => {
    const hits = [
      hit("s2", "暮色", "a1", "浮生听风", ["MSR"], 2),
      hit("s1", "晨光", "a1", "浮生听风", ["MSR"], 1),
    ];
    const result = buildSearchResult(hits, "风");
    expect(result.groups[0]?.songs.map((s) => s.cid)).toEqual(["s2", "s1"]);
  });

  it("组头携带专辑名、艺术家与封面 URL(coverUrlFor 注入)", () => {
    const hits = [
      hit("s1", "晨光", "a1", "浮生听风", ["歌手甲"]),
      hit("s3", "极夜", "a2", "星海回响", ["歌手乙"]),
    ];
    const coverFor = (cid: string): string | null =>
      cid === "a1" ? "http://covers/a1.jpg" : null;
    const result = buildSearchResult(hits, "风", coverFor);
    expectGroup(result, 0, {
      albumCid: "a1",
      albumName: "浮生听风",
      coverUrl: "http://covers/a1.jpg",
    });
    expect(result.groups[0]?.artists).toEqual(["歌手甲"]);
    expectGroup(result, 1, { albumCid: "a2", albumName: "星海回响", coverUrl: null });
  });

  it("albumName 为 null 时组头退回曲名;albumCid 为 null 的散曲各自成组且无封面", () => {
    const hits = [
      hit("s1", "无专辑单曲", null, null, ["歌手"]),
      hit("s2", "另一首单曲", null, null, ["歌手"]),
    ];
    const result = buildSearchResult(hits, "单曲", () => "http://covers/x.jpg");
    expect(result.groupCount).toBe(2);
    expectGroup(result, 0, {
      albumCid: null,
      albumName: "无专辑单曲",
      coverUrl: null,
    });
    expectGroup(result, 1, { albumCid: null, albumName: "另一首单曲", coverUrl: null });
  });

  it("同专辑连续命中合并在一个组里(专辑内散排)", () => {
    const hits = [
      hit("s1", "晨光", "a1", "浮生听风"),
      hit("s3", "极夜", "a2", "星海回响"),
      hit("s2", "暮色", "a1", "浮生听风"),
    ];
    const result = buildSearchResult(hits, "风");
    expect(result.groups.map((g) => g.albumCid)).toEqual(["a1", "a2"]);
    expect(result.groups[0]?.songs.map((s) => s.cid)).toEqual(["s1", "s2"]);
  });

  it("命中标注随组内曲目携带", () => {
    const result = buildSearchResult(
      [
        hit("s1", "晨光", "a1", "浮生听风", ["晨光乐队"]),
        hit("s2", "暮色", "a1", "浮生听风"),
      ],
      "晨光",
    );
    const songs = result.groups[0]?.songs ?? [];
    expect(songs[0]?.hitFields).toContain("name");
    expect(songs[0]?.hitFields).toContain("artists");
    expect(songs[1]?.hitFields).toEqual([]);
  });
});

describe("buildSearchResult 空结果/空查询", () => {
  it("无命中:total 0,组为空", () => {
    const result = buildSearchResult([], "不存在的歌");
    expect(result.total).toBe(0);
    expect(result.groupCount).toBe(0);
    expect(result.groups).toEqual([]);
    expect(result.query).toBe("不存在的歌");
  });

  it("空查询:normalize 后 query 为空串,命中不标注", () => {
    const result = buildSearchResult(
      [hit("s1", "晨光", "a1", "浮生听风")],
      "   ",
    );
    expect(result.query).toBe("");
    expect(result.total).toBe(1);
    expect(result.groups[0]?.songs[0]?.hitFields).toEqual([]);
  });
});
