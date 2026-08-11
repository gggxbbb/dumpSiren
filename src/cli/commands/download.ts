import { statSync } from "node:fs";
import {
  coverUrlForStore,
  downloadSongs,
  type DownloadEvents,
} from "../../download/downloader.js";
import { resolveFfmpeg } from "../../download/ffmpeg.js";
import { resolveTargets } from "../../download/resolve.js";
import type { Store } from "../../types.js";
import type { Progress, UI } from "../presentation/index.js";

export interface DownloadArgs {
  targets: string[];
  yes: boolean;
  dir: string;
  force: boolean;
  lyric: boolean;
  ffmpeg?: string;
  scope?: "song" | "album";
}

/** Human-readable byte size for progress labels and the final summary. */
function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${bytes} B` : `${value.toFixed(1)} ${units[unit]}`;
}

/**
 * `download` command: resolve Targets, preview the plan, confirm, download
 * serially with one progress line per Song, then summarize. All decoration
 * goes to err via the ui facade; nothing is written to out. Business
 * semantics (resolveTargets/downloadSongs calls, cover and ffmpeg handling,
 * exit codes) are unchanged from the pre-presentation cli.ts.
 */
export async function runDownload(args: DownloadArgs, store: Store, ui: UI): Promise<void> {
  // Resolve ffmpeg before any download work: a bogus explicit --ffmpeg path is
  // a hard error; absence falls back to wav + sidecars (ADR-0004).
  let ffmpeg: string | undefined;
  try {
    ffmpeg = resolveFfmpeg(args.ffmpeg);
  } catch (error) {
    ui.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  const scope = args.scope === "song" ? "songs" : args.scope === "album" ? "albums" : "both";
  const plan = resolveTargets(store, args.targets, { scope });
  for (const planError of plan.errors) ui.error(planError.message);
  if (plan.songs.length === 0) {
    ui.error("nothing to download");
    process.exitCode = 1;
    return;
  }

  ui.section("Download");
  ui.muted(`${plan.songs.length} songs selected`);
  ui.table(
    [
      { header: "CID", align: "left" },
      { header: "TITLE", align: "left" },
      { header: "ARTIST", align: "left" },
    ],
    plan.songs.map((song) => [song.cid, song.name, song.artists.join(", ")]),
    { target: "err" },
  );

  if (ffmpeg === undefined) {
    ui.warning(
      "ffmpeg not found — downloads will be stored as wav + sidecar metadata (no FLAC conversion)",
    );
  }

  if (!args.yes) {
    if (!ui.caps.prompts) {
      ui.error("non-interactive terminal — pass --yes to confirm the plan");
      process.exitCode = 1;
      return;
    }
    const answer = await ui.confirm("Start download?", { initial: false });
    if (answer !== "yes") {
      ui.cancelled("Download cancelled");
      return;
    }
  }

  // One progress line per Song (serial downloads, ADR-0005): open on
  // onSongStart, byte updates on onProgress, close on onSongDone.
  let active: Progress | undefined;
  let activeLabel = "";
  const events: DownloadEvents = {
    onSongStart(song, index, total) {
      activeLabel = `Downloading · ${index + 1} / ${total} · ${song.name}`;
      active = ui.progress(activeLabel);
    },
    onProgress(_song, received, totalBytes) {
      if (totalBytes !== null && totalBytes > 0) {
        active?.update(received / totalBytes);
      } else {
        // Unknown total: report landed bytes, never a fake percentage.
        active?.update(0, `${activeLabel} · ${formatBytes(received)}`);
      }
    },
    onSongDone(result) {
      if (result.status === "failed") {
        active?.fail(`${result.cid}: ${result.error ?? "unknown error"}`);
      } else if (result.status === "skipped") {
        active?.done(`${result.path} (already exists)`);
      } else {
        active?.done(result.path);
      }
      active = undefined;
    },
  };

  const startedAt = Date.now();
  const results = await downloadSongs(plan.songs, {
    dir: args.dir,
    force: args.force,
    lyric: args.lyric,
    ...(ffmpeg ? { ffmpeg } : {}),
    coverUrlFor: coverUrlForStore(store),
    events,
  });
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);

  const downloaded = results.filter((r) => r.status === "downloaded");
  const skipped = results.filter((r) => r.status === "skipped").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const bytes = downloaded.reduce((sum, r) => sum + statSync(r.path).size, 0);

  ui.success(
    `Download complete · ${downloaded.length} songs · ${formatBytes(bytes)} · ${elapsed}s`,
  );
  if (skipped > 0) ui.muted(`Skipped ${skipped} already on disk`);
  if (failed > 0) {
    ui.error(`Failed ${failed} song(s)`);
    process.exitCode = 1;
  }
}
