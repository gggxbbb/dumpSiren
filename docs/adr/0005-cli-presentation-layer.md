# 0005. Dedicated CLI presentation layer on clack + cli-table3 + picocolors

All CLI output moves behind a single presentation layer (`src/cli/presentation/`) built on `@clack/prompts` (confirm/select/spinner/progress/log, plus its TTY/Unicode detection helpers), `cli-table3` (CJK-aware table layout), and `picocolors` (centralized theme). Command implementations (`src/cli/commands/`) call a `ui` facade created by a factory (`createUI({ out, err, interactive, color })`) and never touch console, ANSI, or terminal libraries directly.

This deliberately reverses the earlier terminal-kit direction: that work is absent from the tree, and the project returns to a clack-based interaction layer — this time scoped to a traditional (non-TUI) CLI. clack 1.7's built-in `progress()` and `unicodeOr()` mean no extra progress or Unicode-fallback dependencies.

Key routing rules: result data (search table, dump, `--json`) goes to stdout; every decorative/status element (section headers, spinners, progress, prompts, ✓/○/✗ lines) goes to stderr, keeping pipes and JSON output pure. Non-interactive terminals get no prompts — `download` without `--yes` fails with an explicit message instead of reading stdin.

Consequences:

- Downloads become sequential: the concurrency pool is removed from the download path (it stays in `sync`, which needs it for ~1200 metadata fetches). Sequential downloads make per-Song byte-level progress bars possible, and the SIREN CDN saturates a single connection anyway. A purely additive `onProgress` byte hook is threaded through `part.ts`/`downloader.ts`.
- Accent color is cyan (matching clack's built-ins); success=green, warning=yellow, error=red, muted=dim. Changing the theme means editing the presentation layer only.
- The old `string.length`-padded table formatter in `src/search/search.ts` (documented CJK misalignment) is superseded by cli-table3 rendering inside the presentation layer.
