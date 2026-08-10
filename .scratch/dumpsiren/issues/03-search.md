# 03 — search 命令

**Status:** done

**What to build:** `dumpsiren search <query>` searches the local mirror over Song name, artists, and Album name using an FTS5 trigram index, so Chinese substring queries work ("大决战" matches "毛茸茸大决战！") and English partial spelling is tolerated. Results come back ranked by relevance, showing CID, name, artists, and Album name — the CID being the handle users feed to the download command. `--json` emits machine-readable output; `--limit N` caps the result count.

**Blocked by:** 02 — sync 命令

**Status:** ready-for-agent

- [x] A Chinese substring query matches the containing Song name (trigram, not unicode61 whole-token behavior)
- [x] Queries also match against artists and Album name, not just Song name
- [x] Results are ranked with the best match first and include CID / name / artists / Album name
- [x] `--json` produces valid machine-consumable output; `--limit` caps results
- [x] Tests: FTS behavior verified against a real temporary database seeded with known fixture rows (CJK substring, ranking, multi-field match)
