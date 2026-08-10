# 01 — 项目脚手架

**What to build:** A runnable TypeScript CLI skeleton. `pnpm install` pulls exactly the five runtime dependencies (commander, better-sqlite3, ky, hono, @hono/node-server) plus dev tooling (typescript, vitest, pnpm 11, Node ≥ 20, strict TS, NodeNext ESM). `pnpm build` compiles to `dist/`, `pnpm test` runs green, and the installed `dumpsiren` bin answers `--help` with the five subcommands (sync, search, download, dump, serve) stubbed. Package metadata is ready for npm/npx (`bin`, `files`, `prepublishOnly`).

**Blocked by:** None — can start immediately.

**Status:** ready-for-agent

- [ ] `pnpm install && pnpm build && pnpm test` all pass on a fresh checkout
- [ ] Running the bin prints help listing sync / search / download / dump / serve
- [ ] TypeScript strict mode is on; ESM NodeNext output; Node ≥ 20 engines field
- [ ] package.json declares `bin`, `files`, and a `prepublishOnly` build for npx use
- [ ] No runtime dependencies beyond the five agreed ones
