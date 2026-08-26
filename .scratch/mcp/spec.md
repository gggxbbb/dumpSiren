# stdio MCP Server

Status: ready-for-agent

## Problem Statement

The user wants to drive dumpSiren from general-purpose MCP clients (chat agents): ask an agent to search the Monster Siren mirror, look up Songs and Albums, sync the mirror, and download audio — with the agent relaying resulting file paths back to the user. Today dumpSiren only speaks CLI and the local web console; no agent-facing protocol exists. A second, subtler problem: MCP clients launch stdio servers from an unpredictable working directory, so any cwd-relative path behavior (the current `./siren-library` default) would scatter downloads and break status/verify under MCP.

## Solution

A `dumpsiren mcp` subcommand starts an MCP server over stdio (official `@modelcontextprotocol/sdk`). It exposes the mirror as fine-grained semantic tools — trusting the agent to compose them — and returns absolute file paths the agent can hand back to the user. All path resolution is home-anchored so behavior is identical no matter where the client launches the server from. Long-running tools (sync, download) block and report progress via MCP progress notifications.

## User Stories

1. As a chat-agent user, I want to search the mirror by free text, so that I can find Songs and Albums by name in any language (CJK included).
2. As a chat-agent user, I want to look up a Song by CID, so that I can see its artists, source URL, and recorded size.
3. As a chat-agent user, I want to look up an Album by CID, so that I can see its ordered track list.
4. As a chat-agent user, I want to list the mirrored library, optionally filtered by Album, so that I can browse what's available.
5. As a chat-agent user, I want a library status summary (downloaded X/Y, bytes on disk, bytes remaining), so that I know the state of my local collection.
6. As a chat-agent user, I want to verify downloaded files against recorded sizes, so that I can detect missing or corrupt downloads.
7. As a chat-agent user, I want to trigger a full-refresh sync, so that the mirror reflects the current SIREN catalog.
8. As a chat-agent user, I want to see sync progress while it runs, so that the multi-minute operation is observable.
9. As a chat-agent user, I want to download by Target (exact CID, glob, or fuzzy name), so that I can say "download the new Arknights EP" in natural language via the agent.
10. As a chat-agent user, I want the download tool to return absolute file paths with per-Song status (downloaded/skipped/failed), so that the agent can tell me exactly where my files are.
11. As a chat-agent user, I want download progress while it runs, so that album downloads are observable.
12. As a user, I want downloads triggered through MCP to land in the same predictable place every time, regardless of the MCP client's working directory, so that I can always find my files.
13. As a user, I want `status` and `verify` over MCP to look at that same directory, so that the tools never disagree with each other about where the library is.
14. As a chat-agent user, I want a clear "call sync first" error when the mirror doesn't exist yet, so that the agent knows how to recover instead of failing opaquely.
15. As a user, I want the MCP server to start instantly even when the mirror has never been synced, so that client handshake never times out.
16. As a user, I want to override the library directory per download with an absolute (or `~/`) path, so that I can target e.g. an external drive on demand.
17. As a user, I want a relative override path rejected with an explanation, so that I never accidentally download into an unknown cwd.
18. As a chat-agent user, I want structured (JSON) tool output where my client supports it, so that the agent can compose results precisely; with a human-readable text fallback otherwise.
19. As a user, I want FLAC downloads through MCP to behave exactly like the CLI (ffmpeg resolution, wav fallback per ADR-0004), so that there is one download semantic.
20. As a user configuring via `dumpsiren config`, I want relative `db`/`dir` values resolved against my home directory consistently in both CLI and MCP, so that config behaves the same everywhere.

## Implementation Decisions

- **Subcommand, not separate bin**: `dumpsiren mcp` registered in the existing commander dispatch; MCP client configs invoke `npx @gggxbbb/dumpsiren mcp` (or the installed bin).
- **Composition level**: the MCP server composes the `Store` interface directly — a peer of the hono server (ADR-0003 shape), never touching the CLI presentation layer (ADR-0005 untouched). The store is opened lazily: read tools run against `openExistingStore`-style semantics; when the database file is absent, read tools return a tool error (`isError`) whose message instructs the agent to call `sync`; `sync` itself creates the store via `openStore`.
- **SDK**: official `@modelcontextprotocol/sdk` (already added as a runtime dependency, ^1.30.0). Hand-rolling JSON-RPC is rejected (protocol handshake/version-negotiation drift). stdio transport only; no HTTP MCP (ADR-0007).
- **Tool surface** (all semantic, one capability each):
  - `search(query, limit?)` → SearchHit[] + total count.
  - `get_song(cid)` → SongDetail (incl. sizeBytes, sourceUrl).
  - `get_album(cid)` → AlbumDetail incl. ordered tracks.
  - `list_library(albumCid?)` → LibraryRow[].
  - `library_status()` → downloaded X/Y, on-disk bytes, remaining bytes (same semantics as the `status` command).
  - `verify_files()` → ok/missing/mismatch/unverifiable report (same semantics as the `verify` command).
  - `sync()` → full refresh (ADR-0002), blocking, progress notifications fed by the existing `runSync` `onProgress` hook.
  - `download(targets[], dir?, format?)` → per-Song `{cid, path, status: downloaded|skipped|failed, error?}` with absolute paths; blocking; progress notifications fed by the existing `DownloadEvents` hooks; ffmpeg resolution and flac→wav fallback per ADR-0004; an omitted `format` means flac-preferred, exactly matching the CLI (no `format` config key exists).
- **Vocabulary**: tool names and parameters reuse the CONTEXT.md glossary — Targets are CID/glob/fuzzy-name, merged and deduplicated exactly as the CLI's `resolveTargets` does. No new domain terms.
- **Shared computation**: the status/verify computations currently live inside presentation-coupled command functions. Extract them as pure functions over `Store` (+ the existing `existingTarget` disk seam) so CLI commands and MCP tools share one implementation; CLI output unchanged.
- **Directory anchoring** (ADR-0007): a pure resolver decides the effective library directory — precedence: tool `dir` argument > config `dir` > built-in default `~/siren-library` (the CLI's `./siren-library` re-anchored to home under MCP). The resolver accepts only absolute or `~/`-prefixed argument values; anything else is a tool error explaining why. Config `db`/`dir` values are `~/`-expanded and, if relative, resolved against the home directory at load time — one convention shared by CLI and MCP. The resolver is a pure function (home directory passed in), not a `process.chdir` hack.
- **Blocking call model**: sync/download block until done; progress via MCP progress notifications when the client supplies a `progressToken`. No job-id/polling pattern (rejected, ADR-0007). Revisit only if real clients impose tool timeouts.
- **Dual output**: every tool returns `structuredContent` conforming to a declared output schema, plus a short human-readable text content block as fallback.
- **Error convention**: expected failures (unknown CID, unresolvable Target, relative dir rejected, missing database, sync network failure) are tool errors (`isError: true` + actionable message), not protocol errors; the agent can read and recover.

## Testing Decisions

- **What makes a good test here**: exercise external behavior only — JSON-RPC tool requests in, tool results/errors out; filesystem effects in a temp dir. No asserting on internal module wiring.
- **Seam 1 (highest, preferred)**: the MCP protocol itself. Drive the server with the SDK's client over `InMemoryTransport`, backed by a real `Store` on a temp SQLite file. Covers: tool listing, each read tool's happy path, unknown-CID/empty-result behavior, missing-database `isError` guidance, `download` arg validation (relative dir rejected) and its response shape with files already on disk (skipped path — no network), `sync` with a stubbed `SirenApi` (the existing `SirenApi` interface is the network seam, as in current sync tests).
- **Seam 2**: the pure directory resolver — table-driven unit tests for precedence, `~/` expansion, relative-arg rejection, config absolutization (home injected).
- **No new seams** beyond these two; existing ones (`SirenApi`, `existingTarget`, temp-file stores) are reused.
- **Prior art**: the repo's existing vitest suite under `tests/` (temp-dir store fixtures, property-based assertions on event streams in `events.test.ts`, stubbed `spawnImpl` for ffmpeg). Match those conventions: deterministic, isolated, full-suite-safe.

## Out of Scope

- HTTP/SSE MCP transport or any remote access (remote clients can't receive files; the web console already serves remote browsing).
- MCP resources/prompts primitives; tools only.
- Job-based async pattern (job id + polling tool).
- Authentication/authorization (stdio is a local, client-launched pipe).
- Any change to CLI output or presentation layer behavior.
- MV-related tooling (ADR-0006 stands).
- Publishing/release chores beyond the code change itself.

## Further Notes

- Decision record: `docs/adr/0007-stdio-mcp-server.md`.
- Package manager is **pnpm** — never npm.
- Sync and download remain serialized exactly as in the CLI (concurrency pool only inside sync's fetch pass; sequential downloads per ADR-0005 consequences).
