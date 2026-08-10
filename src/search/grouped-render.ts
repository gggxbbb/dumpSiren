import { groupByAlbum, type AlbumGroup } from "../interactive.js";
import { renderCoverImage } from "../terminal-image.js";
import type { LibraryRow } from "../types.js";

/**
 * Format one song line inside a group: `cid  NN. name — artists`.
 * A null trackNumber drops the `NN.` prefix; an empty artist list drops the
 * `— artists` suffix. Lines are indented two spaces under the group header.
 */
function formatSongLine(song: LibraryRow): string {
  const title =
    song.trackNumber === null
      ? song.name
      : `${String(song.trackNumber).padStart(2, "0")}. ${song.name}`;
  const artists = song.artists.join(", ");
  return `  ${song.cid}  ${artists === "" ? title : `${title} — ${artists}`}`;
}

/**
 * Pure text layout for the album-grouped search view. For each group: the
 * cover block from `coverFor` (skipped when it returns null, and never
 * consulted for the Singles group), a `AlbumName — artists` header, then one
 * indented line per song. Groups are separated by a blank line. `coverFor`
 * receives an already-rendered terminal image escape sequence in production;
 * tests stub it with placeholders.
 */
export function formatGroupedResults(
  groups: readonly AlbumGroup[],
  coverFor: (group: AlbumGroup) => string | null = () => null,
): string {
  const lines: string[] = [];
  for (const [index, group] of groups.entries()) {
    if (index > 0) lines.push("");
    if (group.key !== "singles") {
      const cover = coverFor(group);
      if (cover !== null) lines.push(cover);
      const albumArtists = group.songs[0]?.artists ?? [];
      lines.push(
        albumArtists.length > 0
          ? `${group.albumName} — ${albumArtists.join(", ")}`
          : group.albumName,
      );
    } else {
      lines.push(group.albumName);
    }
    for (const song of group.songs) lines.push(formatSongLine(song));
  }
  return lines.join("\n");
}

export interface RenderGroupedSearchOptions {
  /** Resolves a song row to its album cover URL (e.g. coverUrlForStore). */
  coverUrlFor: (row: LibraryRow) => string | null;
  /** Fetch override, forwarded to renderCoverImage. */
  fetchImpl?: typeof fetch;
  /** Sink for the final text block; defaults to console.log. */
  out?: (text: string) => void;
}

/**
 * Side-effect shell around {@link formatGroupedResults}: group the rows,
 * fetch each album cover as a terminal image escape (an unsupported terminal
 * or a fetch/decode failure silently drops that image), and write the
 * composed block to stdout.
 */
export async function renderGroupedSearchResults(
  rows: LibraryRow[],
  opts: RenderGroupedSearchOptions,
): Promise<void> {
  const groups = groupByAlbum(rows, { coverUrlFor: opts.coverUrlFor });
  const covers = new Map<string, string>();
  await Promise.all(
    groups.map(async (group) => {
      if (group.coverUrl === null) return;
      try {
        const rendered = await renderCoverImage(
          group.coverUrl,
          opts.fetchImpl === undefined ? {} : { fetchImpl: opts.fetchImpl },
        );
        if (rendered !== null) covers.set(group.key, rendered);
      } catch {
        // cover unavailable — render the group without an image
      }
    }),
  );
  const text = formatGroupedResults(groups, (group) => covers.get(group.key) ?? null);
  (opts.out ?? console.log)(text);
}
