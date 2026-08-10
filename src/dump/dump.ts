import type { LibraryRow, Store } from "../types.js";

export type DumpFormat = "json" | "csv" | "xml";

/** All supported dump formats — the single membership list for validation. */
export const DUMP_FORMATS: readonly DumpFormat[] = ["json", "csv", "xml"];

/** RFC-4180: quote fields containing `"`, `,`, `\n`, or `\r`; double internal quotes. */
function csvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function renderCsv(rows: readonly LibraryRow[]): string {
  const lines = ["cid,name,artists,albumCid,albumName,trackNumber,sourceUrl,lyricUrl,hasMv"];
  for (const row of rows) {
    lines.push(
      [
        row.cid,
        row.name,
        row.artists.join(";"),
        row.albumCid ?? "",
        row.albumName ?? "",
        row.trackNumber === null ? "" : String(row.trackNumber),
        row.sourceUrl ?? "",
        row.lyricUrl ?? "",
        String(row.hasMv),
      ]
        .map(csvField)
        .join(","),
    );
  }
  return lines.join("\n") + "\n";
}

/** Escape the five XML metacharacters in text and attribute content. */
function xmlEscape(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c] as string,
  );
}

function renderXml(rows: readonly LibraryRow[]): string {
  const lines = ["<songs>"];
  for (const row of rows) {
    const fields: [tag: string, value: string | null][] = [
      ["cid", row.cid],
      ["name", row.name],
      ...row.artists.map((artist): [string, string] => ["artist", artist]),
      ["albumCid", row.albumCid],
      ["albumName", row.albumName],
      ["trackNumber", row.trackNumber === null ? null : String(row.trackNumber)],
      ["sourceUrl", row.sourceUrl],
      ["lyricUrl", row.lyricUrl],
      ["hasMv", String(row.hasMv)],
    ];
    lines.push("  <song>");
    for (const [tag, value] of fields) {
      lines.push(`    <${tag}>${value === null ? "" : xmlEscape(value)}</${tag}>`);
    }
    lines.push("  </song>");
  }
  lines.push("</songs>");
  return lines.join("\n") + "\n";
}

/** Render the flat library view in the requested format. */
export function renderDump(rows: readonly LibraryRow[], format: DumpFormat): string {
  switch (format) {
    case "json":
      return JSON.stringify(rows, null, 2);
    case "csv":
      return renderCsv(rows);
    case "xml":
      return renderXml(rows);
  }
}

/** Pull the library view from the store (optionally one Album) and render it. */
export function dumpLibrary(
  store: Store,
  opts: { format: DumpFormat; albumCid?: string },
): string {
  return renderDump(store.library(opts.albumCid), opts.format);
}
