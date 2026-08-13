# 01 — Persistent defaults (config file)

Type: task
Status: done

## Question

How do users stop repeating `--ffmpeg <path>` / `--dir` / `--db` on every invocation?

## Answer

New `src/lib/config.ts` stores `db` / `dir` / `ffmpeg` in `~/.config/dumpsiren/config.json`
(`$DUMPSIREN_CONFIG` overrides the path for tests). New `dumpsiren config get|set|unset`
command (alias `c`). Assembly precedence in `cli.ts`: explicit flag > config > built-in
default — so `--dir`/`--ffmpeg` commander defaults were removed and resolved at the
action site. Malformed/missing config reads as empty and never breaks a command.

Tests: `tests/config.test.ts` (8), `tests/cli-config.test.ts` (5).
