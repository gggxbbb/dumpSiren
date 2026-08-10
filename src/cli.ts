#!/usr/bin/env node
import { serve } from "@hono/node-server";
import { Command } from "commander";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import * as readline from "node:readline/promises";
import { createSirenApi } from "./siren/api.js";
import { openStore } from "./store/db.js";
import type { Store } from "./types.js";
import { defaultDbPath } from "./store/paths.js";
import { runSync } from "./sync/sync.js";
import { formatSearchTable, runSearch } from "./search/search.js";
import { resolveTargets } from "./download/resolve.js";
import { downloadSongs } from "./download/downloader.js";
import { resolveFfmpeg } from "./download/ffmpeg.js";
import { dumpLibrary, type DumpFormat } from "./dump/dump.js";
import { buildServer } from "./server/server.js";

const program = new Command();

program
  .name("dumpsiren")
  .description(
    "Mirror Monster Siren music metadata locally, search it, and download audio on demand",
  )
  .version("0.1.0")
  .option("--db <path>", "override the database location");

/** Open the mirror if it exists; otherwise tell the user to sync first. */
const openExistingStore = (): Store | null => {
  const { db } = program.opts<{ db?: string }>();
  const dbPath = db ?? defaultDbPath();
  if (!existsSync(dbPath)) {
    console.error(`no local mirror at ${dbPath} — run \`dumpsiren sync\` first`);
    process.exitCode = 1;
    return null;
  }
  return openStore(dbPath);
};

program
  .command("sync")
  .description("fully refresh the local metadata mirror from SIREN")
  .action(async () => {
    const { db } = program.opts<{ db?: string }>();
    const dbPath = db ?? defaultDbPath();
    const store = openStore(dbPath);
    let songsTotal = 0;
    let albumsTotal = 0;
    try {
      console.log(`syncing SIREN metadata into ${dbPath}`);
      await runSync(createSirenApi(), store, (p) => {
        if (p.phase === "songs") songsTotal = p.total;
        else albumsTotal = p.total;
        // in-place progress only on a terminal; pipes get the final summary
        if (process.stdout.isTTY) process.stdout.write(`\r${p.phase} ${p.fetched}/${p.total}   `);
      });
      if (process.stdout.isTTY) process.stdout.write("\n");
      console.log(`sync complete: ${songsTotal} Songs, ${albumsTotal} Albums`);
    } catch (err) {
      if (process.stdout.isTTY) process.stdout.write("\n");
      console.error(`sync failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });

program
  .command("search")
  .description("search Songs by name, artists, or Album name")
  .argument("<query>", "search text")
  .option("--json", "emit machine-readable JSON")
  .option("--limit <n>", "cap the number of results", "20")
  .action((query: string, opts: { json?: boolean; limit: string }) => {
    const store = openExistingStore();
    if (!store) return;
    try {
      const limit = Number.parseInt(opts.limit, 10);
      const hits = runSearch(store, query, { limit: Number.isNaN(limit) ? 20 : limit });
      if (opts.json) console.log(JSON.stringify(hits, null, 2));
      else console.log(formatSearchTable(hits));
    } finally {
      store.close();
    }
  });

program
  .command("download")
  .description("download Songs by CID, glob, or fuzzy name (apt-style)")
  .argument("<target...>", "one or more Targets")
  .option("-y, --yes", "skip the plan confirmation")
  .option("--dir <path>", "library directory", "./siren-library")
  .option("--force", "re-download existing files")
  .option("--no-lyric", "skip .lrc sidecars")
  .option("--ffmpeg <path>", "ffmpeg binary for FLAC conversion (default: PATH lookup; absent → wav + sidecars)")
  .option("--song", "match Targets against Songs only")
  .option("--album", "match Targets against Albums only")
  .action(
    async (
      targets: string[],
      opts: { yes?: boolean; dir: string; force?: boolean; lyric?: boolean; ffmpeg?: string; song?: boolean; album?: boolean },
    ) => {
      // Resolve ffmpeg before any download work: a bogus explicit --ffmpeg
      // path is a hard error; absence falls back to wav + sidecars (ADR-0004).
      let ffmpeg: string | undefined;
      try {
        ffmpeg = resolveFfmpeg(opts.ffmpeg);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
        return;
      }
      const store = openExistingStore();
      if (!store) return;
      try {
        const scope = opts.song ? "songs" : opts.album ? "albums" : "both";
        const plan = resolveTargets(store, targets, { scope });
        for (const error of plan.errors) console.error(error.message);
        if (plan.songs.length === 0) {
          console.error("nothing to download");
          process.exitCode = 1;
          return;
        }
        console.log(`download plan (${plan.songs.length} Songs):`);
        for (const song of plan.songs)
          console.log(`  ${song.cid}  ${song.name} — ${song.artists.join(", ")}${song.albumName ? ` (${song.albumName})` : ""}`);
        if (!opts.yes) {
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
          const answer = await rl.question("Continue? [y/N] ");
          rl.close();
          if (answer.trim().toLowerCase() !== "y") {
            console.log("aborted");
            return;
          }
        }
        const results = await downloadSongs(plan.songs, {
          dir: opts.dir,
          force: opts.force ?? false,
          lyric: opts.lyric ?? true,
          ...(ffmpeg ? { ffmpeg } : {}),
          coverUrlFor: (song) =>
            song.albumCid ? (store.getAlbum(song.albumCid)?.coverUrl ?? null) : null,
        });
        for (const r of results) {
          if (r.status === "downloaded") console.log(`downloaded  ${r.path}`);
          else if (r.status === "skipped") console.log(`skipped     ${r.path} (already exists)`);
          else console.error(`failed      ${r.cid}: ${r.error ?? "unknown error"}`);
        }
        const failed = results.filter((r) => r.status === "failed").length;
        if (failed > 0) process.exitCode = 1;
      } finally {
        store.close();
      }
    },
  );

program
  .command("dump")
  .description("export the flat library view")
  .requiredOption("--format <fmt>", "json | csv | xml")
  .option("--out <file>", "write to a file instead of stdout")
  .option("--album <cid>", "restrict to one Album")
  .action(async (opts: { format: string; out?: string; album?: string }) => {
    if (!["json", "csv", "xml"].includes(opts.format)) {
      console.error(`unknown format "${opts.format}" — expected json | csv | xml`);
      process.exitCode = 1;
      return;
    }
    const store = openExistingStore();
    if (!store) return;
    try {
      const output = dumpLibrary(store, {
        format: opts.format as DumpFormat,
        ...(opts.album !== undefined ? { albumCid: opts.album } : {}),
      });
      if (opts.out) await writeFile(opts.out, output, "utf8");
      else process.stdout.write(output.endsWith("\n") ? output : `${output}\n`);
    } finally {
      store.close();
    }
  });

program
  .command("serve")
  .description("start the embedded web console")
  .option("--port <n>", "listen port", "7878")
  .option("--host <addr>", "listen address", "127.0.0.1")
  .option("--dir <path>", "library directory", "./siren-library")
  .option("--ffmpeg <path>", "ffmpeg binary for FLAC conversion (default: PATH lookup)")
  .action((opts: { port: string; host: string; dir: string; ffmpeg?: string }) => {
    const store = openExistingStore();
    if (!store) return;
    const port = Number.parseInt(opts.port, 10);
    if (Number.isNaN(port)) {
      console.error(`invalid --port "${opts.port}"`);
      process.exitCode = 1;
      store.close();
      return;
    }
    let ffmpeg: string | undefined;
    try {
      ffmpeg = resolveFfmpeg(opts.ffmpeg);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
      store.close();
      return;
    }
    const { app } = buildServer({
      store,
      api: createSirenApi(),
      dir: opts.dir,
      ...(ffmpeg ? { ffmpeg } : {}),
    });
    const server = serve({ fetch: app.fetch, port, hostname: opts.host });
    console.log(`dumpsiren console listening at http://${opts.host}:${port}`);
    console.log(ffmpeg ? `FLAC conversion enabled via ${ffmpeg}` : "ffmpeg not found — downloads fall back to wav + sidecars");
    process.on("SIGINT", () => {
      server.close(() => {
        store.close();
        process.exit(0);
      });
    });
  });

program.parse();
