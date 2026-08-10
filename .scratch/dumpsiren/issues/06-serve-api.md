# 06 — serve API

**Status:** claimed

**What to build:** `dumpsiren serve` starts the embedded hono server on `127.0.0.1:7878` (both overridable) exposing the console's REST JSON API: search (same FTS behavior as the CLI), sync trigger with progress streamed over SSE, per-Song download into the same server-side library directory with the CLI's layout rules, a status endpoint reporting per-Song downloaded state (derived from file existence), and dump endpoints for all three formats. The `siren-library` directory is statically served with HTTP Range support so browser audio seeking works. No authentication; `--host` exposure is at the user's own risk. The API shares the CLI's `--db` and `--dir` settings.

**Blocked by:** 03 — search 命令, 04 — download 命令, 05 — dump 命令

**Status:** ready-for-agent

- [ ] All endpoints work over HTTP against a test instance: search, sync trigger, download, status, dump ×3
- [ ] Sync progress streams to an SSE client as fetched/total events
- [ ] Static serving of the library answers Range requests (206 partial content)
- [ ] Status reflects real file existence in the library directory
- [ ] Downloads triggered via API land in the same layout as CLI downloads
- [ ] Tests: HTTP-level via `app.request` with a mocked API client and real test database / temp library dir
