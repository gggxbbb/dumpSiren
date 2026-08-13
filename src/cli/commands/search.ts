import { formatBytes } from "../../lib/format.js";
import type { Store } from "../../types.js";
import type { UI } from "../presentation/index.js";

export interface SearchArgs {
  query: string;
  json: boolean;
  limit: number;
}

/**
 * `search` command: query the local store and render hits.
 * Human mode → section + count on err, CID/TITLE/ARTIST/SIZE table on out
 * (the only stdout writer; Album is deliberately not a column at this level,
 * sizes shown when sync recorded them, "—" otherwise). `--json` → pure JSON
 * on out, zero decoration. Empty result → warning naming the query. Business
 * semantics (store.search call, limit handling, exit code) unchanged.
 */
export async function runSearch(args: SearchArgs, store: Store, ui: UI): Promise<void> {
  const hits = store.search(args.query, args.limit);

  if (args.json) {
    ui.result(JSON.stringify(hits, null, 2));
    return;
  }

  ui.section("Search", `"${args.query}"`);
  if (hits.length === 0) {
    ui.warning(`No songs match "${args.query}"`);
    return;
  }

  const total = store.searchCount(args.query);

  ui.muted(
    hits.length < total
      ? `${hits.length} of ${total} results — use --limit to see more`
      : `${total} results`,
  );
  ui.table(
    [
      { header: "CID", align: "left" },
      { header: "TITLE", align: "left" },
      { header: "ARTIST", align: "left" },
      { header: "SIZE", align: "right" },
    ],
    hits.map((hit) => [
      hit.cid,
      hit.name,
      hit.artists.join(", "),
      hit.sizeBytes === null ? "—" : formatBytes(hit.sizeBytes),
    ]),
    { target: "out" },
  );
}
