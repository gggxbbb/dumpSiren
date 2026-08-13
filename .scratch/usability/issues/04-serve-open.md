# 04 — serve --open

Type: task
Status: done

## Question

Starting the web console then hand-opening the browser URL is friction.

## Answer

`dumpsiren serve --open` best-effort-opens `http://host:port` in the default
browser via a new `src/lib/open.ts`: `open` (darwin) / `cmd /c start "" <url>`
(win32) / `xdg-open` (linux); unsupported platforms and spawn failures are
silent. `openCommandFor` is a pure, tested function.

Tests: `tests/lib-open.test.ts` (4).
