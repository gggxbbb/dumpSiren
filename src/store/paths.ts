import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Default store location: ~/.dumpSiren/siren.db (directory created on demand). */
export function defaultDbPath(): string {
  const dir = join(homedir(), ".dumpSiren");
  mkdirSync(dir, { recursive: true });
  return join(dir, "siren.db");
}
