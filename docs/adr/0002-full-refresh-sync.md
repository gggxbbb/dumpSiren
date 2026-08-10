# 0002. Full-refresh sync, never incremental

Every `sync` re-fetches all song and album details (~1000 requests against the public API, concurrency-limited to 8) rather than only fetching new CIDs.

The non-obvious constraint: SIREN's CDN URLs (`sourceUrl`, covers) carry date paths (e.g. `/siren/audio/20260809/…`) and **rotate over time** — an incrementally-synced row keeps a URL that silently dies weeks later. Full refresh makes the local database always equal to SIREN's current state, fixing URL rotation, renames, and album re-ordering for free.

Rejected: incremental sync (new CIDs only, `fetchedAt` staleness tracking). It saves a couple of minutes per sync but adds expiry state and, worse, looks correct while `sourceUrl`s rot underneath. Do not "optimize" this without solving URL rotation.
