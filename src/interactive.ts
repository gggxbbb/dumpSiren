import { cancel, confirm, isCancel, log } from "@clack/prompts";
import type { LibraryRow } from "./types.js";

/** True when both stdout and stdin are attached to a terminal. */
export function isInteractive(): boolean {
  return Boolean(process.stdout.isTTY && process.stdin.isTTY);
}

/**
 * Every clack prompt result must pass through this: a cancelled prompt
 * (Ctrl-C) prints a cancel note and exits with code 130.
 */
export function cancelOrExit(value: unknown): void {
  if (!isCancel(value)) return;
  cancel("Cancelled.");
  process.exit(130);
}

const FFMPEG_GATE_MESSAGE =
  "ffmpeg not found. Without it, metadata (title, artists, cover) cannot be embedded into the audio files — output will be the raw WAV file plus separate sidecar files. Continue anyway?";

const FFMPEG_WARN_MESSAGE =
  "ffmpeg not found: metadata (title, artists, cover) will not be embedded into audio files; output will be the raw WAV file plus separate sidecar files. Install ffmpeg or pass --ffmpeg <path>.";

/** Remembers the in-process answer so the gate prompts at most once. */
export interface FfmpegGateState {
  prompted: boolean;
  allowed: boolean;
}

/** Environment the gate logic runs against; injected for testability. */
export interface FfmpegGateEnv {
  isTTY: boolean;
  confirm: (message: string) => Promise<unknown>;
  state: FfmpegGateState;
}

/**
 * Injectable core of {@link ffmpegGate}. Any answer other than an explicit
 * `true` — including a clack cancel symbol (Ctrl-C) — aborts the command.
 */
export async function ffmpegGateCore(
  ffmpeg: string | undefined,
  env: FfmpegGateEnv,
): Promise<boolean> {
  if (ffmpeg !== undefined) return true;
  if (!env.isTTY) return true;
  if (env.state.prompted) return env.state.allowed;
  env.state.prompted = true;
  const answer = await env.confirm(FFMPEG_GATE_MESSAGE);
  env.state.allowed = answer === true;
  return env.state.allowed;
}

const gateState: FfmpegGateState = { prompted: false, allowed: false };

/**
 * ffmpeg decision gate: a resolved path → true immediately; non-TTY →
 * silently true; otherwise ask (once per process) whether to continue
 * without ffmpeg. Decline or Ctrl-C → false.
 */
export function ffmpegGate(ffmpeg: string | undefined): Promise<boolean> {
  return ffmpegGateCore(ffmpeg, {
    isTTY: isInteractive(),
    confirm: (message) => confirm({ message }),
    state: gateState,
  });
}

/** Environment for {@link ffmpegWarnCore}; injected for testability. */
export interface FfmpegWarnEnv {
  isTTY: boolean;
  warn: (message: string) => void;
}

/** Injectable core of {@link ffmpegWarn}. */
export function ffmpegWarnCore(ffmpeg: string | undefined, env: FfmpegWarnEnv): void {
  if (ffmpeg !== undefined || !env.isTTY) return;
  env.warn(FFMPEG_WARN_MESSAGE);
}

/**
 * One-line non-blocking warning for paths that consume the ffmpeg decision
 * without prompting (`download -y`, `serve`). Silent when ffmpeg is
 * resolved or the session is not a TTY.
 */
export function ffmpegWarn(ffmpeg: string | undefined): void {
  ffmpegWarnCore(ffmpeg, {
    isTTY: isInteractive(),
    warn: (message) => log.warn(message),
  });
}

/** One album's songs grouped for display. */
export interface AlbumGroup {
  /** albumCid, or "singles" for songs without an album. */
  key: string;
  /** Album name; "Singles" for the no-album group. */
  albumName: string;
  coverUrl: string | null;
  /** trackNumber ascending (nulls last), ties broken by name. */
  songs: LibraryRow[];
}

function compareSongs(a: LibraryRow, b: LibraryRow): number {
  if (a.trackNumber === null && b.trackNumber === null) return a.name.localeCompare(b.name);
  if (a.trackNumber === null) return 1;
  if (b.trackNumber === null) return -1;
  if (a.trackNumber !== b.trackNumber) return a.trackNumber - b.trackNumber;
  return a.name.localeCompare(b.name);
}

/**
 * Group library rows by album. Group order follows the first appearance of
 * each album in the input (preserving search relevance); within a group,
 * songs sort by trackNumber then name.
 */
export function groupByAlbum(
  rows: LibraryRow[],
  opts?: { coverUrlFor?: (row: LibraryRow) => string | null },
): AlbumGroup[] {
  const groups = new Map<string, AlbumGroup>();
  for (const row of rows) {
    const key = row.albumCid ?? "singles";
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        key,
        albumName: row.albumCid === null ? "Singles" : (row.albumName ?? row.albumCid),
        coverUrl: opts?.coverUrlFor?.(row) ?? null,
        songs: [],
      };
      groups.set(key, group);
    }
    group.songs.push(row);
  }
  for (const group of groups.values()) {
    group.songs.sort(compareSongs);
  }
  return [...groups.values()];
}
