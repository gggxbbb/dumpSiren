#!/usr/bin/env node
import { serve } from "@hono/node-server";
import { note, outro, select, spinner } from "@clack/prompts";
import { text } from "@clack/prompts";
import { Command } from "commander";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import * as readline from "node:readline/promises";
import { createSirenApi } from "./siren/api.js";
import { openStore } from "./store/db.js";
import type { Store } from "./types.js";
import type { LibraryRow } from "./types.js";
import { defaultDbPath } from "./store/paths.js";
import { runSync } from "./sync/sync.js";
import { formatSearchTable } from "./search/search.js";
import { renderGroupedSearchResults } from "./search/grouped-render.js";
import { cancelOrExit, ffmpegGate, ffmpegWarn, isInteractive } from "./interactive.js";
import { resolveTargets } from "./download/resolve.js";
import { coverUrlForStore, downloadSongs } from "./download/downloader.js";
import type { DownloadOptions } from "./download/downloader.js";
import { confirmRetry, promptPlanSelection, runDownloadTasks, summaryLine } from "./download/interactive-plan.js";
import { resolveFfmpeg } from "./download/ffmpeg.js";
import { dumpLibrary, DUMP_FORMATS, type DumpFormat } from "./dump/dump.js";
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
    const spin = isInteractive() ? spinner() : null;
    try {
      if (spin) {
        spin.start("Syncing SIREN metadata…");
      } else {
        console.log(`syncing SIREN metadata into ${dbPath}`);
      }
      await runSync(createSirenApi(), store, (p) => {
        if (p.phase === "songs") songsTotal = p.total;
        else albumsTotal = p.total;
        if (spin) {
          spin.message(`${p.phase} ${p.fetched}/${p.total}`);
        } else if (process.stdout.isTTY) {
          // in-place progress only on a terminal; pipes get the final summary
          process.stdout.write(`\r${p.phase} ${p.fetched}/${p.total}   `);
        }
      });
      const summary = `sync complete: ${songsTotal} Songs, ${albumsTotal} Albums`;
      if (spin) {
        spin.stop();
        outro(summary);
      } else {
        if (process.stdout.isTTY) process.stdout.write("\n");
        console.log(summary);
      }
    } catch (err) {
      if (spin) spin.stop();
      else if (process.stdout.isTTY) process.stdout.write("\n");
      console.error(`sync failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    } finally {
      store.close();
    }
  });

program
  .command("search")
  .description("search Songs by name, artists, or Album name")
  .argument("[query]", "search text")
  .option("--json", "emit machine-readable JSON")
  .option("--limit <n>", "cap the number of results", "20")
  .action(async (query: string | undefined, opts: { json?: boolean; limit: string }) => {
    // Scripts keep the old required-argument semantics: without a terminal
    // (or with --json) there is nothing to prompt with, so fail the way
    // commander did when <query> was mandatory.
    if (query === undefined && (!isInteractive() || opts.json)) {
      console.error("error: missing required argument 'query'");
      console.error("Usage: dumpsiren search [options] <query>");
      process.exitCode = 1;
      return;
    }
    const store = openExistingStore();
    if (!store) return;
    try {
      if (!isInteractive() || opts.json) {
        const limit = Number.parseInt(opts.limit, 10);
        const hits = store.search(query as string, Number.isNaN(limit) ? 20 : limit);
        if (opts.json) console.log(JSON.stringify(hits, null, 2));
        else console.log(formatSearchTable(hits));
        return;
      }
      let searchText = query;
      if (searchText === undefined) {
        // ffmpeg gate before the first interactive element (spec); declining
        // aborts the command with exit code 0 — a clean user choice.
        if (!(await ffmpegGate(resolveFfmpeg(undefined)))) return;
        const answer = await text({
          message: "Search songs, artists, or albums:",
          validate: (value) => ((value ?? "").trim() === "" ? "Query must not be empty" : undefined),
        });
        cancelOrExit(answer);
        searchText = answer as string;
      }
      const limit = Number.parseInt(opts.limit, 10);
      const hits = store.search(searchText, Number.isNaN(limit) ? 20 : limit);
      if (hits.length === 0) {
        console.log("No matches.");
        return;
      }
      await renderGroupedSearchResults(hits, { coverUrlFor: coverUrlForStore(store) });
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
      // ffmpeg decision gate (clack-interactive spec): TTY without -y asks
      // once — decline/Ctrl-C aborts with exit code 0; -y prints a one-line
      // non-blocking warning; non-TTY and resolved ffmpeg stay silent.
      if (opts.yes) ffmpegWarn(ffmpeg);
      else if (!(await ffmpegGate(ffmpeg))) return;
      const store = openExistingStore();
      if (!store) return;
      try {
        if (isInteractive()) {
          // TTY: clack plan confirmation, per-Song task progress, retry loop.
          let songs: LibraryRow[];
          if (targets.length > 0) {
            const scope = opts.song ? "songs" : opts.album ? "albums" : "both";
            const plan = resolveTargets(store, targets, { scope });
            for (const error of plan.errors) console.error(error.message);
            if (plan.songs.length === 0) {
              console.error("nothing to download");
              process.exitCode = 1;
              return;
            }
            if (opts.yes) {
              songs = plan.songs;
            } else {
              songs = await promptPlanSelection(plan.songs);
              if (songs.length === 0) {
                console.error("Nothing to download.");
                process.exitCode = 1;
                return;
              }
            }
          } else {
            const query = await text({
              message: "Search songs to download:",
              validate: (value) => ((value ?? "").trim() === "" ? "Query must not be empty" : undefined),
            });
            cancelOrExit(query);
            const hits = store.search((query as string).trim(), 50);
            if (hits.length === 0) {
              console.log("No matches.");
              return;
            }
            songs = await promptPlanSelection(hits);
            if (songs.length === 0) {
              console.error("Nothing to download.");
              process.exitCode = 1;
              return;
            }
          }
          const downloadOptions: DownloadOptions = {
            dir: opts.dir,
            force: opts.force ?? false,
            lyric: opts.lyric ?? true,
            ...(ffmpeg ? { ffmpeg } : {}),
            coverUrlFor: coverUrlForStore(store),
          };
          let batch = songs;
          for (;;) {
            const results = await runDownloadTasks(batch, downloadOptions);
            console.log(summaryLine(results));
            const failedResults = results.filter((r) => r.status === "failed");
            for (const r of failedResults) console.error(`  ${r.cid}: ${r.error ?? "unknown error"}`);
            if (failedResults.length === 0) return;
            process.exitCode = 1;
            if (!(await confirmRetry(failedResults.length))) return;
            const retryCids = new Set(failedResults.map((r) => r.cid));
            batch = batch.filter((song) => retryCids.has(song.cid));
          }
        }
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
          coverUrlFor: coverUrlForStore(store),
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
  .option("--format <fmt>", "json | csv | xml")
  .option("--out <file>", "write to a file instead of stdout")
  .option("--album <cid>", "restrict to one Album")
  .action(async (opts: { format?: string; out?: string; album?: string }) => {
    let format = opts.format;
    if (format === undefined) {
      if (isInteractive()) {
        const picked = await select<DumpFormat>({
          message: "Pick an export format",
          options: DUMP_FORMATS.map((f) => ({ value: f, label: f })),
        });
        cancelOrExit(picked);
        // cancelOrExit exits the process on a cancel symbol
        format = picked as DumpFormat;
      } else {
        console.error("error: required option '--format <fmt>' not specified");
        process.exitCode = 1;
        return;
      }
    }
    if (!(DUMP_FORMATS as readonly string[]).includes(format)) {
      console.error(`unknown format "${format}" — expected json | csv | xml`);
      process.exitCode = 1;
      return;
    }
    const store = openExistingStore();
    if (!store) return;
    try {
      const output = dumpLibrary(store, {
        format: format as DumpFormat,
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
    if (isInteractive()) {
      note(`http://${opts.host}:${port}`, "dumpsiren console");
      ffmpegWarn(ffmpeg);
    } else {
      console.log(`dumpsiren console listening at http://${opts.host}:${port}`);
      console.log(ffmpeg ? `FLAC conversion enabled via ${ffmpeg}` : "ffmpeg not found — downloads fall back to wav + sidecars");
    }
    process.on("SIGINT", () => {
      server.close(() => {
        store.close();
        process.exit(0);
      });
    });
  });

program.parse();
