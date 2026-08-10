#!/usr/bin/env node
import { Command } from "commander";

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
  .action(notImplemented("sync"));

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
