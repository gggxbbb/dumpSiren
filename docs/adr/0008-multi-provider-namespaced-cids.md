# 0008. Future multi-provider direction: namespaced CIDs (proposed)

Status: proposed — a compass for future design, **not** a commitment. No code changes are made or needed for this now; act on it only when a concrete second provider appears.

## Context

dumpSiren may eventually support metadata providers beyond Monster Siren. The code seams already exist (`SirenApi` and `Store` are interfaces in `src/types.ts`; all consumers depend on the interfaces), so the remaining cost of multi-provider is concentrated in identity semantics: CID is currently defined as SIREN's opaque string and serves as DB primary key, CLI handle, FTS search key, download dedup key, and MCP tool argument. Two providers assigning the same bare id would collide.

## Decision (when the need arises)

- **CID becomes a namespaced string: `<provider-short>/<some-id>`** (e.g. `siren/125029`), following the npm-scope / Docker-image precedent. Interface signatures stay unchanged (`getSong(cid)` still takes one string), which keeps per-callsite migration cost near zero.
- **CIDs stay opaque.** Exactly one `parseCid()` helper may know the `/` separator exists; no ad-hoc `split("/")` anywhere else. This discipline belongs in the CONTEXT.md glossary definition when the change happens.
- **Migration is mechanical**: prefix stored rows (`'siren/' || cid`), accept bare CIDs as `siren/` shorthand for a grace period.
- **Known breakage point**: the web console routes that embed CID in a URL path segment will need encoding or a query-param switch — the one place the `/` actually bites.
- **Provider registry + on/off switch**: a built-in registry mapping short-names to implementations; enabling/disabling is a config list filtered at query time. Cheap once identity is solved.
- **Interface shape caution**: the final provider interface can only be designed with two real implementations in hand (e.g. whether `probeAudioSize` belongs in the shared interface is unknowable with one data point). Don't guess it in advance.

## Considered Options

- **Composite key `(provider, cid)` as a tuple/column pair**: rejected — it changes every interface signature and every consumer's parameter model, and the migration interest grows with each new feature that speaks bare CIDs.
- **Build the provider framework now**: rejected as speculative generality — with a single provider, every abstraction decision is a guess, and the enabling seams already exist.

## Consequences

Until a second provider is real: keep designing new interfaces so CIDs remain opaque strings, and avoid welding CIDs into URL path segments in new routes. Nothing else changes.
