# 0006. mvUrl/mvCoverUrl are vestigial — no MV download feature

Status: accepted

## Context

The song-detail schema carries `mvUrl` and `mvCoverUrl`, and the local mirror
stores them (`songs.mvUrl`, `songs.mvCoverUrl`), exposing `LibraryRow.hasMv`
and a `hasMv` column in dumps. An earlier idea (usability-batch discussion)
was to build an MV download feature on top. Before committing to that, the
fields were probed against the live upstream (2026-08):

- All 898 song details were fetched: **0 have `mvUrl` or `mvCoverUrl`
  populated** (the wire JSON literally contains `"mvUrl": null`).
- No MV endpoints exist: `/api/mv`, `/api/mvs`, `/api/mv/list`,
  `/api/songs/mv`, `/api/song/{cid}/mv` all answer 404.
- The website has no MV section, and its own frontend bundle (the 422 KB umi
  build) contains **zero** references to `mvUrl` / `mvCoverUrl` / `musicVideo`
  — the official frontend never reads these fields either.
- Album details carry no MV fields at all.

## Decision

Do **not** build an MV download feature. The fields are reserved-but-never-
populated upstream schema; there is nothing to download. Real Arknights music
videos live on bilibili/YouTube, which is a different platform, different
scraping surface, and a different copyright posture — out of scope for a
metadata-mirror + audio-download tool.

## Consequences

- The mirror keeps storing `mvUrl` / `mvCoverUrl` / `hasMv` as-is. They are
  always null/false today, but keeping the columns is harmless and keeps the
  mirror forward-compatible if upstream ever populates them.
- No CLI flag, no web button, no download pipeline is added for MV.
- If someone later reconsiders, the verification recipe is documented here:
  scan `GET /api/song/{cid}` for `mvUrl` non-null across the song list first —
  the current scan (0/898) is the baseline.
