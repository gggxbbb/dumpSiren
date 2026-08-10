import { confirm, groupMultiselect, tasks } from "@clack/prompts";
import type { Option, Task } from "@clack/prompts";
import { cancelOrExit, groupByAlbum } from "../interactive.js";
import type { LibraryRow } from "../types.js";
import { downloadSongs } from "./downloader.js";
import type { DownloadOptions, DownloadResult } from "./downloader.js";

/**
 * TTY plan-confirmation and progress rendering for `download` (ticket
 * clack-05): a groupMultiselect grouped by Album, and one clack task per
 * Song driven by DownloadOptions.onSongEvent. Pure builders are exported
 * for tests; the clack flows themselves stay out of unit tests (spec).
 */

/** Option label for one Song in the plan multiselect: cid, track, name, artists. */
export function songOptionLabel(song: LibraryRow): string {
  const nn = song.trackNumber === null ? "--" : String(song.trackNumber).padStart(2, "0");
  return `${song.cid}  ${nn}  ${song.name} — ${song.artists.join(", ")}`;
}

/** Grouped options plus default-all-selected values for the plan groupMultiselect. */
export interface PlanMultiselectConfig {
  options: Record<string, Option<LibraryRow>[]>;
  initialValues: LibraryRow[];
}

/**
 * Build the groupMultiselect configuration: groups keyed by Album name
 * (duplicate names disambiguated with the Album key so the Record cannot
 * collapse two Albums), options in groupByAlbum order, everything selected
 * by default.
 */
export function buildPlanMultiselect(rows: LibraryRow[]): PlanMultiselectConfig {
  const groups = groupByAlbum(rows);
  const options: Record<string, Option<LibraryRow>[]> = {};
  const labelsUsed = new Set<string>();
  for (const group of groups) {
    let label = group.albumName;
    if (labelsUsed.has(label)) label = `${group.albumName} [${group.key}]`;
    labelsUsed.add(label);
    options[label] = group.songs.map((song) => ({ value: song, label: songOptionLabel(song) }));
  }
  return { options, initialValues: groups.flatMap((group) => group.songs) };
}

/** Live task title while bytes flow: a percentage, or MB when the total is unknown. */
export function progressTitle(name: string, received: number, total: number | null): string {
  if (total !== null && total > 0) {
    const pct = Math.min(100, Math.floor((received / total) * 100));
    return `${name} — ${pct}%`;
  }
  return `${name} — ${(received / 1_000_000).toFixed(1)} MB`;
}

/** One-line run overview with per-outcome counts (skipped/failed omitted when zero). */
export function summaryLine(results: readonly DownloadResult[]): string {
  const downloaded = results.filter((r) => r.status === "downloaded").length;
  const skipped = results.filter((r) => r.status === "skipped").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const parts = [`${downloaded} downloaded`];
  if (skipped > 0) parts.push(`${skipped} skipped`);
  if (failed > 0) parts.push(`${failed} failed`);
  return `${parts.join(", ")} (of ${results.length})`;
}

/**
 * Album-grouped multiselect over the download plan; defaults to everything
 * selected and allows an empty selection (the caller reports it). Ctrl-C
 * exits 130 via cancelOrExit.
 */
export async function promptPlanSelection(rows: LibraryRow[]): Promise<LibraryRow[]> {
  const { options, initialValues } = buildPlanMultiselect(rows);
  const picked = await groupMultiselect<LibraryRow>({
    message: `Download plan (${rows.length} Songs) — space toggles, enter confirms`,
    options,
    initialValues,
    required: false,
  });
  cancelOrExit(picked);
  return picked as LibraryRow[];
}

/** Retry prompt after a run with failures; Ctrl-C exits 130. */
export async function confirmRetry(failedCount: number): Promise<boolean> {
  const answer = await confirm({ message: `Retry ${failedCount} failed?` });
  cancelOrExit(answer);
  return answer === true;
}

interface SongRenderState {
  title: string;
  sawTransfer: boolean;
  settled: boolean;
  finalTitle: string;
  notify: ((message: string) => void) | null;
  wake: (() => void) | null;
}

/**
 * Download a batch rendered as one clack task per Song. The downloads run
 * with downloadSongs' normal concurrency; the tasks renderer walks the
 * songs sequentially, each spinner showing live progress driven by
 * onSongEvent (percent/MB → converting… → done/skipped/failed).
 */
export async function runDownloadTasks(
  songs: readonly LibraryRow[],
  opts: DownloadOptions,
): Promise<DownloadResult[]> {
  const states = new Map<string, SongRenderState>();
  for (const song of songs)
    states.set(song.cid, {
      title: song.name,
      sawTransfer: false,
      settled: false,
      finalTitle: "",
      notify: null,
      wake: null,
    });

  const settle = (cid: string, state: SongRenderState, finalTitle: string): void => {
    state.settled = true;
    state.finalTitle = finalTitle;
    state.title = finalTitle;
    state.notify?.(finalTitle);
    state.wake?.();
  };

  const resultsPromise = downloadSongs(songs, {
    ...opts,
    onSongEvent: (event) => {
      const state = states.get(event.song.cid);
      if (state === undefined || state.settled) return;
      if (event.type === "progress") {
        state.sawTransfer = true;
        state.title = progressTitle(event.song.name, event.received, event.total);
        state.notify?.(state.title);
        return;
      }
      if (event.phase === "download") {
        state.sawTransfer = true;
        state.title = `${event.song.name} — downloading…`;
        state.notify?.(state.title);
      } else if (event.phase === "convert") {
        state.title = `${event.song.name} — converting…`;
        state.notify?.(state.title);
      } else if (event.phase === "done") {
        // A Song that never transferred was skipped (target exists).
        settle(
          event.song.cid,
          state,
          state.sawTransfer
            ? `${event.song.name} — done`
            : `${event.song.name} — skipped (already exists)`,
        );
      } else {
        settle(event.song.cid, state, `${event.song.name} — failed: ${event.error ?? "unknown error"}`);
      }
    },
  });
  // A batch-level rejection settles every pending task so the renderer
  // cannot hang, then still propagates.
  const guarded = resultsPromise.catch((err: unknown) => {
    const reason = err instanceof Error ? err.message : String(err);
    for (const [cid, state] of states)
      if (!state.settled) settle(cid, state, `${cid} — failed: ${reason}`);
    throw err;
  });

  const taskList: Task[] = songs.map((song) => ({
    title: song.name,
    task: async (message) => {
      const state = states.get(song.cid);
      if (state === undefined) return song.name;
      if (!state.settled) {
        state.notify = message;
        message(state.title);
        await new Promise<void>((resolve) => {
          if (state.settled) resolve();
          else state.wake = resolve;
        });
      }
      state.notify = null;
      state.wake = null;
      return state.finalTitle;
    },
  }));
  await tasks(taskList);
  return guarded;
}
