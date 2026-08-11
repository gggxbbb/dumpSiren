# 0007. Full-interactive session app on terminal-kit (supersedes 0005, 0006)

The CLI's interaction layer is redesigned a second time. ADR-0005 (clack prompts, interactive-on-missing) and ADR-0006 (capability-detected multi-protocol image rendering) describe the abandoned architecture; both are superseded by this decision.

## Decision

`dumpsiren` is a **full-interactive session application**:

- Running `dumpsiren` in a TTY enters a terminal-kit session: a fullscreen "music library" main screen (album grid + detail pane + status/action bars), with sync, search, batch download, download progress, and web-console launch all navigated from the main screen. No subcommand concept exists.
- **terminal-kit is the single terminal abstraction**: prompts, input, spinner/progress, cursor, screen layout, capability detection, and image rendering all go through it. The project no longer writes terminal escape sequences, detects terminal protocols, or maintains its own image renderers (the hand-rolled kitty/iTerm2/sixel stack of 0006 is deleted; the `sixel`, `sharp`, `jpeg-js`, `pngjs` dependencies are gone).
- **Minimal headless bypass**: `dumpsiren --sync` (unattended mirror refresh) and `dumpsiren --search-json "query"` (machine-readable search output) are the only non-interactive exits. No flags → TTY required; non-TTY invocation without flags errors with exit 1. Legacy commands (sync/search/download/dump/serve as subcommands) are gone; commander is removed (node:util parseArgs).
- UI text is Chinese; headless output stays machine-readable English JSON.
- Business kernels (sync, SQLite store, FTS search, apt-style target resolution, resumable downloads, dump renderers, hono server) are reused unchanged.

## Consequences

- The old apt-style batch download capability survives inside the session: the batch-download entry accepts CID / glob / fuzzy targets and expands albums (the resolveTargets kernel is untouched).
- Terminal state hygiene is an explicit application-layer responsibility: entering the session saves terminal state, every exit path (action-bar quit, Esc cascade, Ctrl-C) restores it; the runApp caller must `process.exit(0)` afterwards (terminal-kit's beforeExit cleanup writes escapes that hit EPIPE on pipes).
- The web console stays as a session action ("启动网页控制台"): confirm → leave the session → serve on 127.0.0.1:7878 with the URL printed.
- Image rendering of covers is delegated to terminal-kit's own pipeline; fidelity issues of the previous sixel path are out of this project's hands by design.
