#!/usr/bin/env node
import { Command } from "commander";
import { existsSync } from "node:fs";
import { openStore } from "./store/db.js";
import type { Store } from "./types.js";
import { defaultDbPath } from "./store/paths.js";
import { loadConfig } from "./lib/config.js";
import { createUI, detectCaps, type UI } from "./cli/presentation/index.js";
import { installHelp } from "./cli/help.js";
import { runSearch } from "./cli/commands/search.js";
import { runSyncCommand } from "./cli/commands/sync.js";
import { runDownload } from "./cli/commands/download.js";
import { runStatus } from "./cli/commands/status.js";
import { runVerify } from "./cli/commands/verify.js";
import { runDump } from "./cli/commands/dump.js";
import { runServe } from "./cli/commands/serve.js";
import { runMcp } from "./cli/commands/mcp.js";
import { runConfig } from "./cli/commands/config.js";
import { VERSION } from "./version.js";

const program = new Command();

program
  .name("dumpsiren")
  .description(
    "Mirror Monster Siren music metadata locally, search it, and download audio on demand",
  )
  .version(VERSION)
  .option("--db <path>", "override the database location");

// One ui facade for the whole process: result data → stdout, decoration →
// stderr; capabilities detected once from the real process streams.
const ui = createUI({ out: process.stdout, err: process.stderr, caps: detectCaps() });

// Persistent defaults (dumpsiren config): explicit flag > config file > default.
const config = loadConfig();

const dbPath = (): string =>
  program.opts<{ db?: string }>().db ?? config.db ?? defaultDbPath();

/**
 * Open the mirror if it exists; otherwise tell the user to sync first.
 * Callers own the returned store's close (except serve, which owns it).
 */
const openExistingStore = (ui: UI): Store | null => {
  const path = dbPath();
  if (!existsSync(path)) {
    ui.error(`no local mirror at ${path} — run \`dumpsiren sync\` first`);
    process.exitCode = 1;
    return null;
  }
  return openStore(path);
};

program
  .command("sync")
  .alias("s")
  .description("fully refresh the local metadata mirror from SIREN")
  .action(async () => {
    const path = dbPath();
    const store = openStore(path);
    try {
      await runSyncCommand(store, path, ui);
    } finally {
      store.close();
    }
  });

program
  .command("search")
  .alias("se")
  .description("search Songs by name, artists, or Album name")
  .argument("<query>", "search text")
  .option("--json", "emit machine-readable JSON")
  .option("--limit <n>", "cap the number of results", "20")
  .action(async (query: string, opts: { json?: boolean; limit: string }) => {
    const store = openExistingStore(ui);
    if (!store) return;
    try {
      const limit = Number.parseInt(opts.limit, 10);
      await runSearch(
        { query, json: opts.json ?? false, limit: Number.isNaN(limit) ? 20 : limit },
        store,
        ui,
      );
    } finally {
      store.close();
    }
  });

program
  .command("download")
  .alias("dl")
  .description("download Songs by CID, glob, or fuzzy name (apt-style)")
  .argument("[target...]", "one or more Targets (omit with --all)")
  .option("-y, --yes", "skip the plan confirmation")
  .option("--all", "download every Song not yet on disk (omit targets)")
  .option("--dir <path>", "library directory (default: ./siren-library, or config dir)")
  .option("--force", "re-download existing files")
  .option("--no-lyric", "skip .lrc sidecars")
  .option("--ffmpeg <path>", "ffmpeg binary for FLAC conversion (default: PATH lookup; absent → wav + sidecars)")
  .option("--song", "match Targets against Songs only")
  .option("--album", "match Targets against Albums only")
  .action(
    async (
      targets: string[],
      opts: { yes?: boolean; all?: boolean; dir?: string; force?: boolean; lyric?: boolean; ffmpeg?: string; song?: boolean; album?: boolean },
    ) => {
      const store = openExistingStore(ui);
      if (!store) return;
      try {
        await runDownload(
          {
            targets,
            yes: opts.yes ?? false,
            all: opts.all ?? false,
            dir: opts.dir ?? config.dir ?? "./siren-library",
            force: opts.force ?? false,
            lyric: opts.lyric ?? true,
            ...(opts.ffmpeg !== undefined || config.ffmpeg !== undefined
              ? { ffmpeg: opts.ffmpeg ?? config.ffmpeg }
              : {}),
            ...(opts.song ? { scope: "song" as const } : opts.album ? { scope: "album" as const } : {}),
          },
          store,
          ui,
        );
      } finally {
        store.close();
      }
    },
  );

program
  .command("status")
  .alias("st")
  .description("show download progress and disk usage vs the mirror")
  .option("--dir <path>", "library directory (default: ./siren-library, or config dir)")
  .action(async (opts: { dir?: string }) => {
    const store = openExistingStore(ui);
    if (!store) return;
    try {
      await runStatus({ dir: opts.dir ?? config.dir ?? "./siren-library" }, store, ui);
    } finally {
      store.close();
    }
  });

program
  .command("verify")
  .alias("v")
  .description("check downloaded files against their recorded sizes")
  .option("--dir <path>", "library directory (default: ./siren-library, or config dir)")
  .action(async (opts: { dir?: string }) => {
    const store = openExistingStore(ui);
    if (!store) return;
    try {
      await runVerify({ dir: opts.dir ?? config.dir ?? "./siren-library" }, store, ui);
    } finally {
      store.close();
    }
  });

program
  .command("dump")
  .alias("d")
  .description("export the flat library view")
  .requiredOption("--format <fmt>", "json | csv | xml")
  .option("--out <file>", "write to a file instead of stdout")
  .option("--album <cid>", "restrict to one Album")
  .action(async (opts: { format: string; out?: string; album?: string }) => {
    const store = openExistingStore(ui);
    if (!store) return;
    try {
      await runDump(
        {
          format: opts.format,
          ...(opts.out !== undefined ? { out: opts.out } : {}),
          ...(opts.album !== undefined ? { album: opts.album } : {}),
        },
        store,
        ui,
      );
    } finally {
      store.close();
    }
  });

program
  .command("serve")
  .alias("sv")
  .description("start the embedded web console")
  .option("--port <n>", "listen port", "7878")
  .option("--host <addr>", "listen address", "127.0.0.1")
  .option("--dir <path>", "library directory (default: ./siren-library, or config dir)")
  .option("--ffmpeg <path>", "ffmpeg binary for FLAC conversion (default: PATH lookup)")
  .option("--open", "open the console in the default browser after startup")
  .action(
    (opts: { port: string; host: string; dir?: string; ffmpeg?: string; open?: boolean }) => {
      const store = openExistingStore(ui);
      if (!store) return;
      // Long-running: runServe owns the store (closes on validation failure and
      // in its SIGINT handler) — no close here.
      runServe(
        {
          port: opts.port,
          host: opts.host,
          dir: opts.dir ?? config.dir ?? "./siren-library",
          ...(opts.ffmpeg !== undefined || config.ffmpeg !== undefined
            ? { ffmpeg: opts.ffmpeg ?? config.ffmpeg }
            : {}),
          open: opts.open ?? false,
        },
        store,
        ui,
      );
    },
  );

// No alias: machine-launched by MCP clients, never hand-typed.
program
  .command("mcp")
  .description("start the MCP server over stdio (for MCP clients / chat agents)")
  .action(async () => {
    await runMcp({ dbPath: dbPath(), config });
  });

program
  .command("config")
  .alias("c")
  .description("persist default values (db / dir / ffmpeg) in the user config file")
  .argument("<action>", "get | set | unset")
  .argument("[key]", "config key — db | dir | ffmpeg")
  .argument("[value]", "new value (set only)")
  .action((action: string, key: string | undefined, value: string | undefined) => {
    if (action !== "get" && action !== "set" && action !== "unset") {
      ui.error(`unknown action "${action}" — expected get | set | unset`);
      process.exitCode = 1;
      return;
    }
    runConfig(
      {
        action,
        ...(key !== undefined ? { key } : {}),
        ...(value !== undefined ? { value } : {}),
      },
      ui,
    );
  });

installHelp(program, ui);

program.parse();
