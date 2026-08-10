# 0003. No-build-step web console

The embedded web console (`dumpsiren serve`) is written as a **vanilla-JS single-page app** — a hand-written `index.html` + `app.js` + `style.css` served as static files — with **no frontend framework and no bundler**. The backend is hono on `@hono/node-server`.

The constraint this protects: the whole package builds with `tsc` alone, so the published npm artifact (consumed via `npx`) stays small and installs fast with no frontend toolchain in the dependency tree. The console's UI (search box, results table, per-row actions, sync progress over SSE) is far below the complexity that would earn React + Vite their build pipeline.

If the UI genuinely outgrows this, migrate deliberately — don't let framework code accrete inside the no-build files.
