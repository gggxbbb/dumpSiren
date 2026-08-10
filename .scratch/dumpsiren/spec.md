# dumpSiren — Spec

Status: ready-for-agent

## Problem Statement

塞壬唱片（Monster Siren）的音乐元数据只能通过网页逐页浏览，音频 URL 藏在单曲详情接口里且 CDN 地址会轮换。用户想要一个本地工具：把 SIREN 的全量元数据镜像到本地数据库，离线可检索，按需下载音频，并有一个网页操作台免去记命令的负担。

## Solution

一个 Node.js CLI（`dumpsiren`，支持 npx），四个命令 + 一个内嵌 web 控制台：

- `dumpsiren sync` —— 全量刷新本地 SQLite 元数据镜像
- `dumpsiren search <query>` —— 全文检索歌名 / artists / 专辑名
- `dumpsiren download <target...>` —— apt 风格的按需下载，Target 支持 CID / 通配符 / 模糊匹配，可展开整张 Album
- `dumpsiren dump --format json|csv|xml` —— 导出扁平库视图
- `dumpsiren serve` —— 内嵌 HTTP 控制台：浏览搜索、一键 sync（进度可见）、逐首下载、在线播放、导出

## User Stories

1. As a SIREN listener, I want to mirror all Song and Album metadata locally, so that I can browse the catalog without the website.
2. As a SIREN listener, I want sync to refresh every Song's detail including sourceUrl, so that stored download links never silently rot when the CDN rotates URLs.
3. As a SIREN listener, I want sync to finish in a few minutes using bounded concurrency, so that I can run it regularly without hammering the API.
4. As a user, I want to search Songs by Chinese or English name fragments, so that I can find "毛茸茸大决战！" by typing "大决战".
5. As a user, I want to search by artist or Album name, so that I can find tracks when I only remember the album.
6. As a user, I want search results ranked by relevance, so that the best match is first.
7. As a user, I want search results to include each Song's CID, so that I can feed it to the download command.
8. As a user, I want to download a single Song by CID, so that I can grab exactly one track.
9. As a user, I want to download several Targets in one command, so that I can batch without repeating myself.
10. As a user, I want a Target that names an Album to expand into its full track list, so that I can download an entire OST in one command.
11. As a user, I want glob patterns in Targets ("Sparkling*"), so that I can match names I only partially remember.
12. As a user, I want plain Targets to fall back to fuzzy substring matching, so that I don't need to learn pattern syntax.
13. As a user, I want to see the merged, deduplicated download plan and confirm it before anything downloads, so that a loose pattern can't surprise me.
14. As a user, I want `-y` to skip the confirmation, so that scripts can run unattended.
15. As a user, I want a Target with zero matches reported clearly without aborting the rest of the plan, so that one typo doesn't void the batch.
16. As a user, I want downloaded files organized as `<Album>/<NN> - <Name>.wav`, so that the library is browsable in any file manager.
17. As a user, I want album-less Songs filed under `_singles/`, so that nothing collides at the root.
18. As a user, I want filesystem-illegal characters in names replaced, so that downloads never crash on Windows.
19. As a user, I want existing files skipped unless I pass `--force`, so that re-running a download is cheap and safe.
20. As a user, I want lyric files saved as `.lrc` sidecars when SIREN has them, so that my player can show lyrics.
21. As a user, I want downloads converted to FLAC with full metadata when ffmpeg is available, so that my library is compact and properly tagged; and I want the original wav plus sidecar metadata when it isn't, so that downloads always work without ffmpeg.
22. As a user, I want to dump the whole library as JSON, so that scripts can consume the catalog.
23. As a user, I want to dump as CSV, so that I can open the catalog in a spreadsheet.
24. As a user, I want to dump as XML, so that XML-based tooling can consume the catalog.
25. As a user, I want dump to emit a flat library view with Album expanded and track number included, so that consumers don't need to join tables.
26. As a user, I want dump restricted to one Album via a flag, so that I can export just what I need.
27. As a user, I want a web console where I can search and browse the library, so that I don't need to remember CLI syntax.
28. As a user, I want to trigger sync from the web console and watch its progress, so that I know it's working.
29. As a user, I want to trigger per-Song downloads from the web console and see which Songs are already on disk, so that I can manage the library visually.
30. As a user, I want to play downloaded Songs in the browser with seek support, so that I can listen without opening a player.
31. As a user, I want download links for all three dump formats in the web console, so that exports are one click.
32. As a user, I want the console bound to localhost by default, so that I don't accidentally expose my library to the network.
33. As a user, I want to install and run the tool via npx, so that I can try it without a global install.

## Implementation Decisions

- **Single TypeScript package**, strict mode, compiled with `tsc` to ESM/NodeNext, targeting Node ≥ 20. Package manager pnpm. Published to npm with a `bin` entry so `npx dumpsiren` works.
- **Runtime dependencies are exactly five**: commander (CLI parsing), better-sqlite3 (storage), ky (HTTP client — retry with backoff, 10s timeout), hono + @hono/node-server (web console). No axios, no express, no bundled ffmpeg (always user-supplied, ADR-0004), no frontend framework.
- **SIREN API client** is an SDK-style module with four operations: list all Songs, get one Song's detail, list all Albums, get one Album's detail. Each operation is independently mockable. Note the upstream quirk: Album payloads spell the field `artistes` while Song payloads use `artists`.
- **Sync is always a full refresh** (ADR-0002): fetch the Song list and Album list, then every Song detail and every Album detail through a concurrency pool limited to 8. Never incremental — SIREN CDN URLs carry date paths and rotate, so stored `sourceUrl`s would silently rot. Progress is reported through a callback the web console forwards over SSE.
- **Local store is SQLite** (ADR-0001), one file at a user-level default path overridable with `--db`. Schema: a Songs table, an Albums table, and an FTS5 virtual table over Song name, artists, and Album name using the **trigram tokenizer** (the default unicode61 tokenizer cannot match inside Chinese names).
- **Search** queries the FTS index and returns ranked rows: CID, name, artists, Album name. `--json` for machine consumption, `--limit` to cap results.
- **Download Target resolution** (apt semantics): each Target is tried in order — exact CID (Song, then Album), glob if it contains `*`/`?`, otherwise fuzzy substring — always against both Song names and Album names. Album hits expand to their track lists. All hits merge into one plan deduplicated by CID. The plan prints and requires confirmation unless `-y`. Zero-match Targets produce an apt-style "unable to locate" error but do not abort the plan. `--song` / `--album` constrain the search space when names collide.
- **Download file layout**: `<dir>/<Album name>/<NN> - <Song name>.<ext>`, where NN is the track number from the Album's ordered track list; Songs without an Album go to `_singles/` with no number. Filesystem-illegal characters `\/:*?"<>|` become `_`. Existing files are skipped (reported) unless `--force`. When `lyricUrl` is present, a same-named `.lrc` sidecar downloads too, disabled by `--no-lyric`. Default dir `./siren-library`, overridable with `--dir`.
- **Audio packaging is FLAC-preferred** (ADR-0004): with ffmpeg available (`--ffmpeg <path>` beats PATH lookup) the wav is converted to FLAC with ffmpeg-written metadata (Vorbis comments: title/artists/Album/track/lyrics) and the Album cover attached; without ffmpeg the wav is stored bit-identical alongside sidecar metadata (per-Song JSON, `.lrc`, Album `cover.<ext>`). `.flac` and `.wav` are interchangeable targets for the same Song. All auxiliary fetches are best-effort and never fail the download.
- **Downloads are resumable**: in-flight audio lives in `<final>.part` with a `<final>.part.json` control file (source URL + Content-Length); restarts resume via HTTP Range (the CDN honors 206), finalize atomically, and clean up the control file.
- **Dump** emits a flat library view — one row per Song with Album expanded (`albumCid`, `albumName`), `trackNumber`, `sourceUrl`, `lyricUrl`, `hasMv`. JSON is an array of these objects; CSV flattens (artists joined with `;`); XML nests under `<songs><song>`. Default stdout, `--out` for a file, `--album <cid>` to filter.
- **Web console** (`dumpsiren serve`, default `127.0.0.1:7878`): REST JSON API (search / sync / download / status / dump) + static hosting. Sync progress streams over SSE. The `siren-library` directory is statically served with HTTP Range support so browser audio seeking works. The frontend is a **no-build vanilla SPA** (ADR-0003) — hand-written HTML/JS/CSS shipped as static files; the package keeps a single `tsc` build pipeline.
- **Web downloads go to the same server-side library directory** with the same layout rules as the CLI; per-Song downloaded state is derived from file existence.

## Testing Decisions

Good tests verify external behavior through public interfaces at pre-agreed seams, never implementation details; expected values come from known literals, not recomputation. No mocking of own modules — mocks only at the system boundary (the SIREN API client and, inside downloader tests, HTTP).

Seams under test (agreed with the user during design):

- **target-resolver** — the resolution rules (CID → glob → fuzzy, Album expansion, dedupe, zero-match errors) as a pure function against a seeded test database. Highest logic density in the project.
- **db search** — FTS5 trigram behavior including CJK substring matching and ranking, against a real temporary SQLite file.
- **sync orchestration** — `runSync(api, db, onProgress)` with a mocked API client and real test database: full refresh replaces stale rows, progress callbacks fire.
- **downloader** — file layout, illegal-character sanitization, skip-existing/force, `.lrc` sidecars, against a real temp directory with mocked HTTP.
- **dump renderers** — JSON/CSV/XML shapes and escaping from known fixture rows.
- **server** — HTTP-level tests via `app.request` with a mocked API client and real test database: search, status, dump, and the download flow.

Not tested: the commander CLI wiring (plumbing, no behavior) and the thin ky client module.

## Out of Scope

- Streaming proxy (playing audio straight from `sourceUrl` without downloading) — deliberately cut; the console plays only the local library.
- Authentication / multi-user — the console binds localhost; `--host` exposure is at the user's own risk.
- Bundling an ffmpeg binary — ffmpeg is always user-supplied via `--ffmpeg` or PATH; when absent, downloads fall back to wav + sidecars (ADR-0004).
- Incremental sync — explicitly rejected (ADR-0002).
- Mobile-tuned UI polish — the console needs to be usable, not beautiful.
- i18n of the CLI itself.

## Further Notes

- Upstream API facts verified by direct probing: `GET /api/songs` returns the full list (~898 Songs); `sourceUrl` only exists on `GET /api/song/{cid}`; Album detail carries the ordered track list. Audio is currently served as `.wav` (tens of MB per track).
- The project glossary (`CONTEXT.md`) defines CID, Song, Album, Target; ADRs 0001–0003 cover SQLite, full-refresh sync, and the no-build console. These are binding for implementation vocabulary.
