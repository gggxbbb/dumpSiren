# 06 — Batch download of everything missing (web)

Type: task
Status: done

## Question

The console can only download one Song at a time; downloading a fresh library
means hundreds of clicks.

## Answer

`POST /api/download-all` plans every Song whose wav/flac is absent (same
existence rule as `/api/status`), runs the shared `downloadSongs` serially in
the background, and streams SSE frames on `/api/download-all/progress`
(`start` / `song-done` / terminal `complete {downloaded,skipped,failed}`).
Single-flight: 409 while running; 200 `{started:false}` when nothing is
missing. The sync and download-all SSE paths share a new `SseJob` helper
(`createSseJob` + `sseStream`) that preserves the old sync frame semantics
verbatim. Frontend: a "下载全部未下载" button with progress + summary text.

Tests: `tests/server/server.test.ts` — frame sequence via gated fetch (5 new).
Note: the first Song's `start` frame is broadcast synchronously with the POST,
before any SSE client can subscribe; assertions start at Song 2.
