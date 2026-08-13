import { serve } from "@hono/node-server";
import { resolveFfmpeg } from "../../download/ffmpeg.js";
import { openBrowser } from "../../lib/open.js";
import { createSirenApi } from "../../siren/api.js";
import { buildServer } from "../../server/server.js";
import type { Store } from "../../types.js";
import type { UI } from "../presentation/index.js";

export interface ServeArgs {
  port: string;
  host: string;
  dir: string;
  ffmpeg?: string;
  open?: boolean;
}

/**
 * Start the embedded web console. Long-running: unlike the other commands,
 * serve owns the store — it closes on startup-validation failure and in the
 * SIGINT graceful-shutdown handler, so the assembly layer must not close it.
 */
export function runServe(args: ServeArgs, store: Store, ui: UI): void {
  const port = Number.parseInt(args.port, 10);
  if (Number.isNaN(port)) {
    ui.error(`invalid --port "${args.port}"`);
    process.exitCode = 1;
    store.close();
    return;
  }
  let ffmpeg: string | undefined;
  try {
    ffmpeg = resolveFfmpeg(args.ffmpeg);
  } catch (err) {
    ui.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    store.close();
    return;
  }
  const { app } = buildServer({
    store,
    api: createSirenApi(),
    dir: args.dir,
    ...(ffmpeg ? { ffmpeg } : {}),
  });
  const server = serve({ fetch: app.fetch, port, hostname: args.host });
  ui.success(`dumpsiren console listening at http://${args.host}:${port}`);
  ui.muted(
    ffmpeg
      ? `FLAC conversion enabled via ${ffmpeg}`
      : "ffmpeg not found — downloads fall back to wav + sidecars",
  );
  if (args.open) {
    openBrowser(`http://${args.host}:${port}`);
    ui.info("opening the console in your default browser");
  }
  process.on("SIGINT", () => {
    server.close(() => {
      store.close();
      process.exit(0);
    });
  });
}
