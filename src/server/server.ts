import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { coverUrlForStore, downloadSongs, targetPath } from "../download/downloader.js";
import { dumpLibrary, DUMP_FORMATS, type DumpFormat } from "../dump/dump.js";
import { runSync } from "../sync/sync.js";
import type { SirenApi, Store, SyncProgress } from "../types.js";

export interface ServerDeps {
  store: Store;
  api: SirenApi;
  /** Library directory: downloads land here and /library/* serves it. */
  dir: string;
  /** Mocking seam for downloads (system boundary: HTTP). */
  fetchImpl?: typeof fetch;
  /** Resolved ffmpeg binary; when set, downloads take the FLAC path (ADR-0004). */
  ffmpeg?: string;
}

/** One outbound SSE frame. */
interface SseFrame {
  event?: string;
  data: string;
}

const DUMP_CONTENT_TYPES: Record<DumpFormat, string> = {
  json: "application/json",
  csv: "text/csv",
  xml: "application/xml",
};

/**
 * Build the web console app. Pure composition over the CLI building blocks:
 * same FTS search, same full-refresh sync, same download layout, same dump
 * renderers — only the transport (HTTP + SSE) is new.
 */
export function buildServer(deps: ServerDeps): { app: Hono } {
  const app = new Hono();

  // --- sync single-flight state -------------------------------------------
  const syncState = {
    running: false,
    listeners: new Set<(frame: SseFrame) => void>(),
  };
  const broadcast = (frame: SseFrame): void => {
    for (const listener of [...syncState.listeners]) listener(frame);
  };

  app.get("/api/search", (c) => {
    const q = c.req.query("q")?.trim();
    if (!q) return c.json({ error: "missing query parameter q" }, 400);
    const parsed = Number.parseInt(c.req.query("limit") ?? "", 10);
    const limit = Number.isNaN(parsed) ? 20 : parsed;
    return c.json({ hits: deps.store.search(q, limit), total: deps.store.searchCount(q) });
  });

  app.post("/api/sync", (c) => {
    if (syncState.running) return c.json({ error: "sync already running" }, 409);
    syncState.running = true;
    let last: SyncProgress | null = null;
    void (async (): Promise<void> => {
      try {
        await runSync(deps.api, deps.store, (p) => {
          last = p;
          broadcast({ data: JSON.stringify(p) });
        });
        broadcast({ event: "done", data: JSON.stringify(last ?? { status: "complete" }) });
      } catch (err) {
        // background failures surface on the progress stream, not the POST
        broadcast({
          event: "done",
          data: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
        });
      } finally {
        syncState.running = false;
        syncState.listeners.clear();
      }
    })();
    return c.json({ started: true }, 202);
  });

  app.get("/api/sync/progress", (c) =>
    streamSSE(c, async (stream) => {
      if (!syncState.running) {
        await stream.writeSSE({ event: "done", data: JSON.stringify({ status: "idle" }) });
        return;
      }
      // lib ES2022 / Node 20: no Promise.withResolvers — executor form it is
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const listener = (frame: SseFrame): void => {
        const written = stream
          .writeSSE(
            frame.event === undefined
              ? { data: frame.data }
              : { event: frame.event, data: frame.data },
          )
          .catch(() => {});
        if (frame.event === "done") {
          syncState.listeners.delete(listener);
          // flush the done frame before letting the stream close
          void written.finally(() => finish());
        }
      };
      syncState.listeners.add(listener);
      stream.onAbort(() => {
        syncState.listeners.delete(listener);
        finish();
      });
      // the sync may have finished between the check and the subscription
      if (!syncState.running) {
        syncState.listeners.delete(listener);
        await stream.writeSSE({ event: "done", data: JSON.stringify({ status: "idle" }) });
        return;
      }
      await finished;
    }),
  );

  app.post("/api/download", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }
    if (typeof body !== "object" || body === null || !("cid" in body)) {
      return c.json({ error: "body must be { cid: string }" }, 400);
    }
    const cid: unknown = body.cid;
    if (typeof cid !== "string" || cid === "") {
      return c.json({ error: "body must be { cid: string }" }, 400);
    }
    const song = deps.store.getSong(cid);
    if (!song) return c.json({ error: `unknown CID ${cid}` }, 404);
    const [result] = await downloadSongs([song], {
      dir: deps.dir,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.ffmpeg ? { ffmpeg: deps.ffmpeg } : {}),
      coverUrlFor: coverUrlForStore(deps.store),
    });
    return c.json({ result });
  });

  app.get("/api/status", (c) =>
    c.json({
      songs: deps.store
        .library()
        .map((row) => ({
          cid: row.cid,
          // .flac and .wav are interchangeable targets for the same Song (ADR-0004)
          downloaded:
            existsSync(targetPath(row, deps.dir)) || existsSync(targetPath(row, deps.dir, "flac")),
        })),
    }),
  );

  // Full library rows with downloaded state — the console's browse view.
  app.get("/api/library", (c) =>
    c.json({
      songs: deps.store.library().map((row) => ({
        ...row,
        downloaded:
          existsSync(targetPath(row, deps.dir)) || existsSync(targetPath(row, deps.dir, "flac")),
      })),
    }),
  );

  app.get("/api/dump", (c) => {
    const format = c.req.query("format");
    if (!(DUMP_FORMATS as readonly string[]).includes(format ?? "")) {
      return c.json({ error: `unknown format "${format ?? ""}" — expected json | csv | xml` }, 400);
    }
    const album = c.req.query("album");
    const output = dumpLibrary(deps.store, {
      format: format as DumpFormat,
      ...(album !== undefined ? { albumCid: album } : {}),
    });
    return c.body(output, 200, { "Content-Type": DUMP_CONTENT_TYPES[format as DumpFormat] });
  });

  // --- static hosting ------------------------------------------------------
  // The library dir, with Range support for browser audio seeking
  // (@hono/node-server's serve-static answers 206 natively).
  app.use(
    "/library/*",
    serveStatic({
      root: deps.dir,
      rewriteRequestPath: (path) => path.replace(/^\/library/, ""),
    }),
  );

  // The no-build console SPA (ADR-0003). Mounted only when the directory
  // exists — it ships with ticket 07; until then / falls through to 404.
  const publicDir = fileURLToPath(new URL("../../public", import.meta.url));
  if (existsSync(publicDir)) {
    app.use("/*", serveStatic({ root: publicDir }));
  }

  return { app };
}
