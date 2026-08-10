# 0005. Terminal interaction layer: clack, interactive-on-missing, sixel-only covers

The CLI gains a real interaction layer built on `@clack/prompts`, replacing the three hand-rolled touchpoints (readline y/N confirm, `\r` progress line, plain console.log).

Two binding principles, both user-mandated:

1. **Interactive-on-missing, never interactive-by-force.** When CLI arguments are sufficient, behavior matches the pre-clack version exactly (plus beautified rendering); interactive prompts appear only when a TTY session is missing arguments. Non-TTY / `--json` / piped sessions run the legacy code path untouched — no clack import is even exercised, no prompt can ever fire, scripts are byte-safe.
2. **Always trust the user's terminal to be modern.** No terminal-capability detection matrix, no fallback chain. Album covers are emitted as sixel graphics, period; a terminal that can't render sixel is that terminal's problem. This deletes the entire probe-and-degrade module that would otherwise exist.

Consequences:

- The download plan confirmation is a `groupMultiselect` (albums as groups, all pre-selected), which makes the confirmation itself the plan-refinement surface; the old y/N gate survives only in non-TTY mode.
- ffmpeg absence is a hard confirm gate (continue = accept wav+sidecar fallback / cancel = abort) placed before the first interactive element of every TTY command except `dump`; `download -y` and `serve` get a one-line non-blocking warning instead, because they consume the ffmpeg decision without interacting.
- Download progress needs byte-level truth, so `downloadToPart` gains an optional `onBytes` callback and `downloadSongs` an optional `onSongEvent` channel. Callers that don't pass them (server, non-TTY CLI) pay zero cost and see zero behavior change.
- Image decoding is pure JS (jpeg-js / pngjs) — no native dependency enters the package for the sake of cover art.
