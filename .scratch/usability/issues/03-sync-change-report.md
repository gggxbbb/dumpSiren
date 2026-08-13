# 03 — Sync change report

Type: task
Status: done

## Question

Full-refresh sync silently replaces the mirror — users can't tell what changed
(new songs? removed albums?).

## Answer

`Store.cids()` (new minimal seam: two `SELECT cid` queries) snapshotted before
`runSync`; after success the command computes set diffs and appends a compact
segment to the completion line only when nonzero:
`Sync complete · 898 songs · 291 albums · 2.4s · +12/-3 songs · +2 albums`.

Tests: `tests/cli-sync.test.ts` — first-sync `+N`, unchanged re-sync omits the
segment, mixed add/remove `+1/-1 songs · -1 albums` (3 new).
