import type { LibraryRow, Store } from "../types.js";

/** The merged, deduplicated download plan produced by Target resolution. */
export interface ResolvedPlan {
  songs: LibraryRow[];
  errors: { target: string; message: string }[];
}

/**
 * Target resolution with apt semantics. Per target, in order:
 * 1. exact CID — Song first, then Album (expanded to its ordered tracks);
 * 2. glob match when the target contains `*` or `?`;
 * 3. case-insensitive substring match otherwise.
 * Name matches of kind "album" expand to their ordered tracks. All hits merge
 * into one plan deduplicated by CID, preserving first-seen order. A target
 * with zero hits records an apt-style error without aborting the rest.
 */
export function resolveTargets(
  store: Store,
  targets: readonly string[],
  opts?: { scope?: "both" | "songs" | "albums" },
): ResolvedPlan {
  const scope = opts?.scope ?? "both";
  const songs: LibraryRow[] = [];
  const errors: { target: string; message: string }[] = [];
  const seen = new Set<string>();

  const addSong = (row: LibraryRow | null): boolean => {
    if (!row) return false;
    if (seen.has(row.cid)) return true;
    seen.add(row.cid);
    songs.push(row);
    return true;
  };

  // Album expansion: tracks are already ordered by trackNumber; songs outside
  // the mirror are skipped silently.
  const expandAlbum = (albumCid: string): number => {
    const album = store.getAlbum(albumCid);
    if (!album) return 0;
    let hits = 0;
    for (const track of album.tracks) {
      if (addSong(store.getSong(track.cid))) hits += 1;
    }
    return hits;
  };

  for (const target of targets) {
    let hits = 0;
    const song = store.getSong(target);
    if (song) {
      addSong(song);
      hits += 1;
    } else if (store.getAlbum(target)) {
      // the Album matched — it is a hit even if its tracks are all absent
      // from the mirror (expansion then legitimately yields zero songs)
      expandAlbum(target);
      hits += 1;
    } else {
      const mode = target.includes("*") || target.includes("?") ? "glob" : "substring";
      for (const match of store.matchNames({ pattern: target, mode, scope })) {
        if (match.kind === "song") {
          hits += addSong(store.getSong(match.cid)) ? 1 : 0;
        } else {
          expandAlbum(match.cid);
          hits += 1;
        }
      }
    }
    if (hits === 0) {
      errors.push({ target, message: `Unable to locate target '${target}'` });
    }
  }
  return { songs, errors };
}
