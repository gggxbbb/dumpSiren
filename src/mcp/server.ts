import { existsSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import { z } from "zod";
import { coverUrlForStore, downloadSongs } from "../download/downloader.js";
import { resolveFfmpeg } from "../download/ffmpeg.js";
import { resolveTargets } from "../download/resolve.js";
import { formatBytes } from "../lib/format.js";
import type { Config } from "../lib/config.js";
import { computeLibraryStatus, computeVerifyReport } from "../lib/report.js";
import { createSirenApi } from "../siren/api.js";
import { openStore } from "../store/db.js";
import { runSync } from "../sync/sync.js";
import type { SirenApi, Store } from "../types.js";
import { VERSION } from "../version.js";
import { resolveLibraryDir } from "./dirs.js";

/**
 * The dumpSiren MCP server (ADR-0007): the mirror exposed to chat agents as
 * fine-grained semantic tools over stdio. A peer of the hono web console
 * (ADR-0003) — it composes the Store interface directly and never touches
 * the CLI presentation layer (ADR-0005).
 *
 * The store is opened lazily so the server starts instantly even when the
 * mirror has never been synced: read tools then return a tool error telling
 * the agent to call `sync`, and `sync` itself creates the store.
 */

export interface McpServerDeps {
  /** Mirror database path (already resolved via --db > config > default). */
  dbPath: string;
  /** Home directory — anchors all path resolution (ADR-0007). */
  home: string;
  /** Loaded user config (db/dir already home-anchored). */
  config: Config;
  /** Network seam (tests inject a scripted SirenApi). */
  api?: SirenApi;
  /** Download network seam (tests inject a scripted fetch). */
  fetchImpl?: typeof fetch;
}

export interface McpServerHandle {
  server: McpServer;
  /** Close the transport connection and the lazily-opened store. */
  close(): Promise<void>;
}

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

const ok = (structuredContent: Record<string, unknown>, text: string): CallToolResult => ({
  content: [{ type: "text", text }],
  structuredContent,
});

const fail = (message: string): CallToolResult => ({
  content: [{ type: "text", text: message }],
  isError: true,
});

/**
 * Progress forwarding (blocking call model, ADR-0007): when the client sent a
 * progressToken, every emitted progress point becomes a progress notification.
 * Returns undefined without a token. `flush` awaits the notifications already
 * handed to the transport so they reach the client before the tool result.
 */
function progressReporter(extra: Extra): {
  report(progress: number, total?: number, message?: string): void;
  flush(): Promise<void>;
} {
  const token = extra._meta?.progressToken;
  const pending: Promise<void>[] = [];
  const flush = async (): Promise<void> => {
    await Promise.all(pending);
  };
  if (token === undefined) return { report: () => {}, flush };
  return {
    report(progress, total, message) {
      pending.push(
        extra.sendNotification({
          method: "notifications/progress",
          params: {
            progressToken: token,
            progress,
            ...(total !== undefined ? { total } : {}),
            ...(message !== undefined ? { message } : {}),
          },
        }),
      );
    },
    flush,
  };
}

const libraryRowSchema = z.object({
  cid: z.string(),
  name: z.string(),
  artists: z.array(z.string()),
  albumCid: z.string().nullable(),
  albumName: z.string().nullable(),
  trackNumber: z.number().nullable(),
  sourceUrl: z.string().nullable(),
  lyricUrl: z.string().nullable(),
  hasMv: z.boolean(),
  sizeBytes: z.number().nullable(),
});

const searchHitSchema = libraryRowSchema.extend({ rank: z.number() });

const storedAlbumSchema = z.object({
  cid: z.string(),
  name: z.string(),
  artists: z.array(z.string()),
  coverUrl: z.string(),
  coverDeUrl: z.string(),
  intro: z.string(),
  belong: z.string(),
  tracks: z.array(z.object({ cid: z.string(), trackNumber: z.number() })),
});

const downloadResultSchema = z.object({
  cid: z.string(),
  path: z.string(),
  status: z.enum(["downloaded", "skipped", "failed"]),
  error: z.string().optional(),
});

export function createMcpServer(deps: McpServerDeps): McpServerHandle {
  const { dbPath, home, config } = deps;
  const api = deps.api ?? createSirenApi();

  const server = new McpServer({
    name: "dumpsiren",
    version: VERSION,
  });

  // Lazy store: read tools run against the mirror only when it exists; sync
  // creates it. One cached instance per server (better-sqlite3 is sync).
  let store: Store | null = null;
  const missingMirror = (): CallToolResult =>
    fail(`no local mirror at ${dbPath} — call the sync tool first to create it`);
  const existingStore = (): Store | null => {
    if (store === null) {
      if (!existsSync(dbPath)) return null;
      store = openStore(dbPath);
    }
    return store;
  };
  const storeForSync = (): Store => {
    if (store === null) store = openStore(dbPath);
    return store;
  };

  server.registerTool(
    "search",
    {
      description:
        "Search the Monster Siren mirror by free text (Song name, artists, or Album name; CJK supported). Returns ranked hits plus the total match count.",
      inputSchema: {
        query: z.string().describe("search text"),
        limit: z.number().int().positive().optional().describe("cap the number of hits (default 20)"),
      },
      outputSchema: { hits: z.array(searchHitSchema), total: z.number() },
    },
    ({ query, limit }) => {
      const s = existingStore();
      if (!s) return missingMirror();
      const capped = limit ?? 20;
      const hits = s.search(query, capped);
      const total = s.searchCount(query);
      return ok(
        { hits, total },
        total === 0 ? `No hits for "${query}"` : `${hits.length} of ${total} hit(s) for "${query}"`,
      );
    },
  );

  server.registerTool(
    "get_song",
    {
      description: "Look up a Song by CID: artists, Album, source URL, and recorded size.",
      inputSchema: { cid: z.string().describe("the Song's CID") },
      outputSchema: { song: libraryRowSchema },
    },
    ({ cid }) => {
      const s = existingStore();
      if (!s) return missingMirror();
      const song = s.getSong(cid);
      if (!song) return fail(`no Song with CID "${cid}" — use search to find CIDs`);
      return ok({ song }, `${song.name} — ${song.artists.join(", ")} (${cid})`);
    },
  );

  server.registerTool(
    "get_album",
    {
      description: "Look up an Album by CID, including its ordered track list.",
      inputSchema: { cid: z.string().describe("the Album's CID") },
      outputSchema: { album: storedAlbumSchema },
    },
    ({ cid }) => {
      const s = existingStore();
      if (!s) return missingMirror();
      const album = s.getAlbum(cid);
      if (!album) return fail(`no Album with CID "${cid}" — use search to find CIDs`);
      return ok({ album }, `${album.name} (${cid}) · ${album.tracks.length} track(s)`);
    },
  );

  server.registerTool(
    "list_library",
    {
      description: "List the mirrored library, optionally restricted to one Album.",
      inputSchema: {
        albumCid: z.string().optional().describe("restrict to this Album's CID"),
      },
      outputSchema: { songs: z.array(libraryRowSchema) },
    },
    ({ albumCid }) => {
      const s = existingStore();
      if (!s) return missingMirror();
      const songs = albumCid === undefined ? s.library() : s.library(albumCid);
      return ok({ songs }, `${songs.length} song(s) in the library`);
    },
  );

  server.registerTool(
    "library_status",
    {
      description:
        "Summarize the local collection against the mirror: downloaded X/Y, bytes on disk, bytes remaining (same numbers as the `status` CLI command).",
      inputSchema: {},
      outputSchema: {
        dir: z.string(),
        total: z.number(),
        downloaded: z.number(),
        toDownload: z.number(),
        downloadedBytes: z.number(),
        remainingBytes: z.number(),
        unknownSizeCount: z.number(),
      },
    },
    (_args) => {
      const s = existingStore();
      if (!s) return missingMirror();
      const dir = resolveLibraryDir({ ...(config.dir !== undefined ? { configDir: config.dir } : {}), home });
      const status = computeLibraryStatus(s, dir);
      return ok(
        { dir, ...status },
        `${status.total} songs · ${status.downloaded} downloaded · ${status.toDownload} to go · on disk ${formatBytes(status.downloadedBytes)} · remaining ${formatBytes(status.remainingBytes)}`,
      );
    },
  );

  server.registerTool(
    "verify_files",
    {
      description:
        "Check downloaded files against their sync-recorded sizes: ok / missing / size-mismatch / unverifiable (FLAC or no recorded size). Same semantics as the `verify` CLI command.",
      inputSchema: {},
      outputSchema: {
        dir: z.string(),
        total: z.number(),
        ok: z.number(),
        missing: z.array(z.object({ name: z.string(), cid: z.string() })),
        mismatches: z.array(
          z.object({
            name: z.string(),
            cid: z.string(),
            path: z.string(),
            expected: z.number(),
            actual: z.number(),
          }),
        ),
        unverified: z.number(),
      },
    },
    (_args) => {
      const s = existingStore();
      if (!s) return missingMirror();
      const dir = resolveLibraryDir({ ...(config.dir !== undefined ? { configDir: config.dir } : {}), home });
      const report = computeVerifyReport(s, dir);
      return ok(
        { dir, ...report },
        `${report.total} checked · OK ${report.ok} · missing ${report.missing.length} · mismatch ${report.mismatches.length} · unverifiable ${report.unverified}`,
      );
    },
  );

  server.registerTool(
    "sync",
    {
      description:
        "Fully refresh the local mirror from the SIREN catalog (ADR-0002). Blocks until done; sends progress notifications when the client supplies a progress token. Creates the mirror when it does not exist yet.",
      inputSchema: {},
      outputSchema: { songs: z.number(), albums: z.number() },
    },
    async (_args, extra) => {
      const progress = progressReporter(extra);
      const s = storeForSync();
      try {
        await runSync(api, s, (p) => {
          progress.report(p.fetched, p.total, `Fetching ${p.phase}`);
        });
      } catch (error) {
        await progress.flush();
        return fail(`sync failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      await progress.flush();
      const counts = s.cids();
      return ok(
        { songs: counts.songs.length, albums: counts.albums.length },
        `Synced ${counts.songs.length} songs and ${counts.albums.length} albums`,
      );
    },
  );

  server.registerTool(
    "download",
    {
      description:
        "Download Songs by Target (exact CID, glob, or fuzzy name — merged and deduplicated like the CLI). Blocks until done; sends progress notifications when the client supplies a progress token. Returns absolute per-Song paths with status downloaded/skipped/failed. FLAC conversion follows the CLI (ffmpeg resolution, wav fallback per ADR-0004).",
      inputSchema: {
        targets: z.array(z.string()).min(1).describe("one or more Targets (CID / glob / fuzzy name)"),
        dir: z
          .string()
          .optional()
          .describe("library directory override — absolute or ~/ only (relative paths are rejected)"),
        format: z
          .enum(["flac", "wav"])
          .optional()
          .describe("flac (default, falls back to wav + sidecars without ffmpeg) or wav"),
      },
      outputSchema: {
        dir: z.string(),
        results: z.array(downloadResultSchema),
        errors: z.array(z.object({ target: z.string(), message: z.string() })),
      },
    },
    async ({ targets, dir, format }, extra) => {
      let libraryDir: string;
      try {
        libraryDir = resolveLibraryDir({
          ...(dir !== undefined ? { dir } : {}),
          ...(config.dir !== undefined ? { configDir: config.dir } : {}),
          home,
        });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
      const s = existingStore();
      if (!s) return missingMirror();

      // FLAC-preferred (ADR-0004): format "wav" skips conversion entirely;
      // otherwise resolve ffmpeg exactly like the CLI (explicit config path
      // must exist; PATH lookup otherwise; absent → wav + sidecar fallback).
      let ffmpeg: string | undefined;
      if (format !== "wav") {
        try {
          ffmpeg = resolveFfmpeg(config.ffmpeg);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      }

      const plan = resolveTargets(s, targets);
      if (plan.songs.length === 0) {
        const detail = plan.errors.map((e) => e.message).join("; ");
        return fail(detail === "" ? "nothing to download" : `nothing to download: ${detail}`);
      }

      const progress = progressReporter(extra);
      const results = await downloadSongs(plan.songs, {
        dir: libraryDir,
        force: false,
        lyric: true,
        ...(ffmpeg !== undefined ? { ffmpeg } : {}),
        ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
        coverUrlFor: coverUrlForStore(s),
        events: {
          onSongStart: (song, index, total) => {
            progress.report(index, total, `Downloading ${song.name}`);
          },
          onSongDone: (result, index, total) => {
            progress.report(index + 1, total, `${result.status}: ${result.cid}`);
          },
        },
      });
      await progress.flush();

      const downloaded = results.filter((r) => r.status === "downloaded").length;
      const skipped = results.filter((r) => r.status === "skipped").length;
      const failedCount = results.filter((r) => r.status === "failed").length;
      return ok(
        {
          dir: libraryDir,
          results: results.map((r) => ({
            cid: r.cid,
            path: r.path,
            status: r.status,
            ...(r.error !== undefined ? { error: r.error } : {}),
          })),
          errors: plan.errors,
        },
        `${downloaded} downloaded · ${skipped} skipped · ${failedCount} failed → ${libraryDir}`,
      );
    },
  );

  return {
    server,
    async close() {
      await server.close();
      store?.close();
      store = null;
    },
  };
}
