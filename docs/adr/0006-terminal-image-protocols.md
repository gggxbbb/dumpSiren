# 0006. Terminal image rendering: capability detection + multi-protocol (Kitty-first)

Supersedes the image half of ADR-0005's principle 2 ("always trust the terminal, sixel only, no detection"). The user reversed it after watching the hand-rolled sixel encoder render as full-screen garbage on Windows Terminal.

Terminal covers now go through **capability detection + multi-protocol adapters**, priority order:

1. **Kitty Graphics Protocol** (default when detected) — image bytes (PNG via sharp) chunked base64 in APC `ESC_G` sequences; GPU-rendered by the terminal, supports clear.
2. **iTerm2 OSC 1337** — base64 inline file escape.
3. **Sixel** — fallback ONLY, enabled solely when the environment says sixel is supported; encoded with the `sixel` npm package. The hand-rolled sixel encoder is deleted.

Detection is environment-based (TERM / TERM_PROGRAM / COLORTERM / WT_SESSION / KITTY_WINDOW_ID), injectable for tests. No renderer matched → the image is silently skipped (text output always stands alone).

Consequences:

- All decoding/resize/transcode goes through `sharp` (prebuilt native); jpeg-js and pngjs are gone, and with them the "no native deps for cover art" consequence of ADR-0005.
- The renderer interface (`supported / render / clear`) is decoupled from TUI layout — search rendering just writes the returned string.
- Character-art / half-block / ANSI-color image emulation is banned as a primary path.
