/**
 * 搜索视图纯逻辑:查询归一化、命中字段标注、按专辑分组。
 *
 * 不依赖 terminal-kit / Node,可单测。视图(search.ts)只做渲染与输入,
 * 分组/排序/标注的全部决策都在这一层。
 *
 * 数据流:store.search(q, limit) 返回按 FTS 排名排序的 SearchHit[] →
 * buildSearchResult() 按专辑分组(组头 = 专辑名 + 艺术家 + 封面 URL,
 * 组内曲目保持排名顺序,每首带命中字段标注)。
 */
import type { SearchHit } from "../../types.js";

/** 命中字段(对查询词做不区分大小写的子串匹配)。 */
export type HitField = "name" | "artists" | "albumName";

/** 带命中标注的搜索结果行。 */
export interface AnnotatedHit extends SearchHit {
  /** 命中的字段;查询词为空时为 []。 */
  hitFields: readonly HitField[];
}

/** 一组同专辑命中(组头信息 + 组内曲目)。 */
export interface SearchGroup {
  /** 专辑 CID;null = 未归属专辑的散曲。 */
  albumCid: string | null;
  /** 组头专辑名;无专辑名时退回曲名。 */
  albumName: string;
  /** 组头艺术家(取组内首个命中的 artists)。 */
  artists: readonly string[];
  /** 封面 URL;null = 缺图(占位)。 */
  coverUrl: string | null;
  /** 组内曲目,保持 FTS 排名顺序。 */
  songs: AnnotatedHit[];
}

/** 一次搜索的完整结果(渲染输入)。 */
export interface SearchResult {
  /** 归一化后的查询词(去首尾空白)。 */
  query: string;
  /** 命中歌曲总数。 */
  total: number;
  /** 组数(含散曲单曲组)。 */
  groupCount: number;
  groups: SearchGroup[];
}

/** 归一化查询词:去首尾空白。 */
export function normalizeQuery(query: string): string {
  return query.trim();
}

/**
 * 命中字段标注:查询词对歌名/艺术家/专辑名做不区分大小写子串匹配。
 * 空查询词不标注任何字段。专辑名为 null 时不参与匹配。
 */
export function annotateHit(hit: SearchHit, query: string): AnnotatedHit {
  const q = normalizeQuery(query).toLowerCase();
  const fields: HitField[] = [];
  if (q !== "") {
    if (hit.name.toLowerCase().includes(q)) fields.push("name");
    if (hit.artists.some((artist) => artist.toLowerCase().includes(q))) fields.push("artists");
    if (hit.albumName !== null && hit.albumName.toLowerCase().includes(q)) {
      fields.push("albumName");
    }
  }
  return { ...hit, hitFields: fields };
}

/** 散曲(albumCid 为 null)的分组键:每首独立成组(组头 = 曲名),不与任何真实 CID 冲突。 */
function noAlbumKey(cid: string): string {
  return `\u0000no-album:${cid}\u0000`;
}

/**
 * 按专辑分组(排序 = 稳定分组):
 * - 组顺序 = 命中首次出现的顺序(store.search 已按 FTS 排名排序);
 * - 组内曲目保持命中顺序;
 * - albumCid 为 null 的散曲每首独立成组(组头 = 曲名,无封面)。
 *
 * coverUrlFor 可选注入(测试可传映射表):专辑 CID → 封面 URL。
 */
export function buildSearchResult(
  hits: readonly SearchHit[],
  query: string,
  coverUrlFor?: (albumCid: string) => string | null,
): SearchResult {
  const q = normalizeQuery(query);
  const groups: SearchGroup[] = [];
  const byKey = new Map<string, SearchGroup>();

  for (const hit of hits) {
    const annotated = annotateHit(hit, q);
    const key = hit.albumCid ?? noAlbumKey(hit.cid);
    let group = byKey.get(key);
    if (group === undefined) {
      group = {
        albumCid: hit.albumCid,
        albumName: hit.albumName ?? hit.name,
        artists: hit.artists,
        coverUrl: hit.albumCid === null ? null : (coverUrlFor?.(hit.albumCid) ?? null),
        songs: [],
      };
      byKey.set(key, group);
      groups.push(group);
    }
    group.songs.push(annotated);
  }

  return { query: q, total: hits.length, groupCount: groups.length, groups };
}
