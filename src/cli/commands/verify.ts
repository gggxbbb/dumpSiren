import { formatBytes } from "../../lib/format.js";
import { computeVerifyReport } from "../../lib/report.js";
import type { Store } from "../../types.js";
import type { UI } from "../presentation/index.js";

export interface VerifyArgs {
  dir: string;
}

/**
 * `verify` command: compare every on-disk Song against its sync-recorded size.
 * A missing file, or a wav whose on-disk size ≠ sizeBytes, is a problem
 * (exit 1). A converted .flac, or a Song with no recorded size, cannot be
 * size-checked — counted as unverifiable, not an error. The report is the
 * command's result → stdout.
 */
export async function runVerify(args: VerifyArgs, store: Store, ui: UI): Promise<void> {
  const report = computeVerifyReport(store, args.dir);

  ui.section("Verify", args.dir);
  ui.result(`${report.total} songs checked`);
  ui.result(`OK: ${report.ok}`);
  ui.result(`Missing: ${report.missing.length}`);
  ui.result(`Size mismatch: ${report.mismatches.length}`);
  ui.result(`Unverifiable (FLAC or no recorded size): ${report.unverified}`);
  for (const m of report.missing) ui.result(`  missing: ${m.name} (${m.cid})`);
  for (const m of report.mismatches) {
    ui.result(
      `  mismatch: ${m.name} (${m.cid}) — expected ${formatBytes(m.expected)}, found ${formatBytes(m.actual)}`,
    );
    ui.result(`    ${m.path}`);
  }
  if (report.missing.length > 0 || report.mismatches.length > 0) process.exitCode = 1;
}
