# 07 — 网页控制台前端

**Status:** done

**What to build:** A no-build vanilla single-page app (ADR-0003 — hand-written HTML/JS/CSS shipped as static files, no framework, no bundler) served by the console, covering the agreed capability set: a search box with ranked result table (CID, name, artists, Album); a sync button with live progress fed by the SSE stream; a per-Song download button with downloaded/not-downloaded state; in-browser playback of downloaded Songs (audio element against the Range-capable static host); and three dump download links (JSON/CSV/XML). Usable, not polished — no mobile-specific work.

**Blocked by:** 06 — serve API

**Status:** ready-for-agent

- [x] Searching from the page shows ranked results without using the terminal
- [x] The sync button shows live fetched/total progress until completion
- [x] Each result row shows downloaded state and can trigger a download
- [x] A downloaded Song plays in the browser and the seek bar works
- [x] All three dump formats are downloadable from the page
- [x] The page is hand-written static assets — no build step added to the package pipeline
