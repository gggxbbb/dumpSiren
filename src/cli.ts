#!/usr/bin/env node
import { Command } from "commander";
import { createSirenApi } from "./api.js";
import { openStore } from "./db.js";
import { defaultDbPath } from "./paths.js";
import { runSync } from "./sync.js";

const program = new Command();

program
  .name("dumpsiren")
  .description(
    "Mirror Monster Siren music metadata locally, search it, and download audio on demand",
  )
  .version("0.1.0")
  .option("--db <path>", "override the database location");

const notImplemented = (name: string) => () => {
  console.error(`${name} is not implemented yet`);
  process.exitCode = 1;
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
  .action(notImplemented("search"));

program
  .command("download")
  .description("download Songs by CID, glob, or fuzzy name (apt-style)")
  .argument("<target...>", "one or more Targets")
  .option("-y, --yes", "skip the plan confirmation")
  .option("--dir <path>", "library directory", "./siren-library")
  .option("--force", "re-download existing files")
  .option("--no-lyric", "skip .lrc sidecars")
  .option("--song", "match Targets against Songs only")
  .option("--album", "match Targets against Albums only")
  .action(notImplemented("download"));

program
  .command("dump")
  .description("export the flat library view")
  .requiredOption("--format <fmt>", "json | csv | xml")
  .option("--out <file>", "write to a file instead of stdout")
  .option("--album <cid>", "restrict to one Album")
  .action(notImplemented("dump"));

program
  .command("serve")
  .description("start the embedded web console")
  .option("--port <n>", "listen port", "7878")
  .option("--host <addr>", "listen address", "127.0.0.1")
  .option("--dir <path>", "library directory", "./siren-library")
  .action(notImplemented("serve"));

program.parse();
