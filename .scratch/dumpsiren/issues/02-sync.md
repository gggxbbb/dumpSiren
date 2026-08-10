# 02 — sync 命令

**Status:** claimed

**What to build:** `dumpsiren sync` performs a full refresh of the local mirror: it fetches the Song list and Album list from the SIREN API, then every Song detail and every Album detail through a concurrency pool limited to 8 (ky client with 2 retries and 10s timeout), and replaces the local SQLite contents so the database always equals SIREN's current state (ADR-0002 — never incremental, CDN URLs rotate). Progress is exposed through a callback (fetched N of total) for later SSE use, and printed to the terminal during the run. The SDK-style API client exposes four independently mockable operations and handles the upstream `artists`/`artistes` spelling quirk. The SQLite store (ADR-0001) lives at a user-level default path overridable by `--db`, with a schema holding Songs, Albums, and each Album's ordered track numbers.

**Blocked by:** 01 — 项目脚手架

**Status:** ready-for-agent

- [ ] Running `dumpsiren sync` populates the local database with all Songs and Albums from the live API
- [ ] Re-running sync replaces stale rows — deleted upstream entries disappear, changed fields update
- [ ] Every Song row carries `sourceUrl`, `lyricUrl`, and MV flags after sync (detail fetch, not list-only)
- [ ] Fetch concurrency never exceeds 8; transient failures retry with backoff (max 2), requests time out at 10s
- [ ] A progress callback reports fetched/total as the run proceeds
- [ ] Tests: sync orchestration verified against a mocked API client with a real temporary database, including the stale-row replacement case
