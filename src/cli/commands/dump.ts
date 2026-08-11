import { writeFile } from "node:fs/promises";
import { dumpLibrary, DUMP_FORMATS, type DumpFormat } from "../../dump/dump.js";
import type { Store } from "../../types.js";
import type { UI } from "../presentation/index.js";

export interface DumpArgs {
  format: string;
  out?: string;
  album?: string;
}

/**
 * Export the flat library view. Result data goes to `ui.result` (pure stdout,
 * no decoration); the `--out` confirmation and errors go to stderr via the ui.
 * The store is owned by the assembly layer — do not close it here.
 */
export async function runDump(args: DumpArgs, store: Store, ui: UI): Promise<void> {
  if (!(DUMP_FORMATS as readonly string[]).includes(args.format)) {
    ui.error(`unknown format "${args.format}" — expected json | csv | xml`);
    process.exitCode = 1;
    return;
  }
  const output = dumpLibrary(store, {
    format: args.format as DumpFormat,
    ...(args.album !== undefined ? { albumCid: args.album } : {}),
  });
  if (args.out !== undefined) {
    await writeFile(args.out, output, "utf8");
    ui.success(`Wrote ${args.out}`);
  } else {
    // ui.result appends "\n"; strip the render's own trailing newline so the
    // bytes on stdout stay identical to the pre-presentation behavior.
    ui.result(output.endsWith("\n") ? output.slice(0, -1) : output);
  }
}
