import { statSync } from "node:fs";
import {
  coverUrlForStore,
  downloadSongs,
  type DownloadEvents,
} from "../../download/downloader.js";
import { resolveFfmpeg, ffmpegVersion } from "../../download/ffmpeg.js";
import { resolveTargets, type ResolvedPlan } from "../../download/resolve.js";
import { existingTarget } from "../../lib/disk.js";
import { formatBytes } from "../../lib/format.js";
import type { Store } from "../../types.js";
import type { Progress, UI } from "../presentation/index.js";

export interface DownloadArgs {
  targets: string[];
  yes: boolean;
  dir: string;
  force: boolean;
  lyric: boolean;
  all: boolean;
  ffmpeg?: string;
  scope?: "song" | "album";
}

const songWord = (n: number): string => `song${n === 1 ? "" : "s"}`;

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

  if (args.all && args.targets.length > 0) {
    ui.error("--all cannot be combined with song targets");
    process.exitCode = 1;
    return;
  }

  const scope = args.scope === "song" ? "songs" : args.scope === "album" ? "albums" : "both";
  // --all plans every Song not yet on disk (all of them under --force), like
  // an apt "upgrade"; target mode resolves the given Targets as before.
  const plan: ResolvedPlan = args.all
    ? {
        songs: store
          .library()
          .filter((song) => args.force || existingTarget(song, args.dir) === null),
        errors: [],
      }
    : resolveTargets(store, args.targets, { scope });
  for (const planError of plan.errors) ui.error(planError.message);
  if (plan.songs.length === 0) {
    if (args.all) {
      // --all with every Song already on disk is a successful no-op, not an error
      const total = store.library().length;
      ui.section("Download");
      ui.muted(`Nothing to download — all ${total} songs already on disk`);
      return;
    }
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
      { header: "SIZE", align: "right" },
    ],
    plan.songs.map((song) => [
      song.cid,
      song.name,
      song.artists.join(", "),
      song.sizeBytes === null ? "—" : formatBytes(song.sizeBytes),
    ]),
    { target: "err" },
  );

  // apt-style size estimate from sync's HEAD probes: what will download vs
  // what is already on disk. Unknown sizes degrade the estimate, never the
  // plan; --force counts existing files as to-be-downloaded.
  let existingBytes = 0;
  let existingCount = 0;
  let toDownloadBytes = 0;
  let toDownloadCount = 0;
  let unknownSizeCount = 0;
  for (const song of plan.songs) {
    if (args.force) {
      toDownloadCount += 1;
      if (song.sizeBytes !== null) {
        toDownloadBytes += song.sizeBytes;
      } else {
        const present = existingTarget(song, args.dir);
        if (present !== null) {
          try {
            toDownloadBytes += statSync(present).size;
          } catch {
            unknownSizeCount += 1;
          }
        } else {
          unknownSizeCount += 1;
        }
      }
      continue;
    }
    const present = existingTarget(song, args.dir);
    if (present !== null) {
      existingCount += 1;
      try {
        existingBytes += statSync(present).size;
      } catch {
        existingBytes += song.sizeBytes ?? 0;
      }
    } else {
      toDownloadCount += 1;
      if (song.sizeBytes !== null) toDownloadBytes += song.sizeBytes;
      else unknownSizeCount += 1;
    }
  }
  if (toDownloadCount > 0) {
    if (toDownloadBytes > 0) {
      ui.muted(
        `Need to download ${formatBytes(toDownloadBytes)} (${toDownloadCount} ${songWord(toDownloadCount)})`,
      );
    } else {
      ui.muted(
        `Need to download ${toDownloadCount} ${songWord(toDownloadCount)} (size unknown — run sync to record sizes)`,
      );
    }
  }
  if (existingCount > 0) {
    ui.muted(
      `Already on disk: ${formatBytes(existingBytes)} (${existingCount} ${songWord(existingCount)}, skipped)`,
    );
  }
  if (unknownSizeCount > 0 && toDownloadBytes > 0) {
    ui.muted(`Sizes unknown for ${unknownSizeCount} ${songWord(unknownSizeCount)} — not included in the estimate`);
  }
  // Everything already on disk: nothing to fetch — exit 0 without prompting
  // or running (toDownloadCount === 0 implies the whole plan exists, since
  // --force counts existing files as to-download).
  if (toDownloadCount === 0) {
    ui.muted(`Nothing to download — all ${existingCount} ${songWord(existingCount)} already on disk`);
    return;
  }

  // FFmpeg availability, binary, and version (both branches) plus the
  // format/size accounting hint (ADR-0004). The version probe is best-effort:
  // a resolvable binary that fails -version still reports its path.
  if (ffmpeg === undefined) {
    ui.info("FFmpeg: not found");
    ui.warning(
      "Downloads will be stored as wav + sidecar metadata (no FLAC conversion) — the extra .json/.lrc sidecars mean the actual disk usage will be larger than the wav alone",
    );
  } else {
    const version = ffmpegVersion(ffmpeg);
    ui.info(`FFmpeg: ${ffmpeg}${version === null ? " (version unknown)" : ` (${version})`}`);
    ui.info("Downloads will be converted to FLAC — the on-disk size will differ from the source wav");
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
  // onSongStart, byte updates on onProgress, close on onSongDone. The bar is
  // the whole-run estimate: finished songs' real sizes + this song's landed
  // bytes against the recorded total (toDownloadBytes). Resume prefixes count
  // — they are bytes already on disk. No recorded sizes → landed bytes only,
  // never a fake percentage.
  let active: Progress | undefined;
  let activeLabel = "";
  let completedBytes = 0;
  const events: DownloadEvents = {
    onSongStart(song, index, total) {
      activeLabel = `Downloading · ${index + 1} / ${total} · ${song.name}`;
      active = ui.progress(activeLabel);
    },
    onProgress(_song, received) {
      const landed = completedBytes + received;
      if (toDownloadBytes > 0) {
        const fraction = Math.min(1, landed / toDownloadBytes);
        active?.update(
          fraction,
          `${activeLabel} · ${formatBytes(landed)} / ${formatBytes(toDownloadBytes)}`,
        );
      } else {
        active?.update(0, `${activeLabel} · ${formatBytes(landed)}`);
      }
    },
    onSongDone(result) {
      if (result.status === "downloaded") {
        try {
          completedBytes += statSync(result.path).size;
        } catch {
          // file vanished mid-run; keep the estimate-based accounting
        }
      }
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
