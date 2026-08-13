# 02 — Command aliases

Type: task
Status: done

## Question

Long command names make daily CLI use tedious. Short aliases?

## Answer

commander `.alias()` on every command: `s` sync, `se` search, `dl` download, `st` status,
`v` verify, `d` dump, `sv` serve, `c` config. The custom help renderer already joins
`name|alias` in the COMMANDS column from the live registry — no help changes needed
beyond the test mirror. The config command's argument terms widen the COMMANDS column,
so the help alignment test now locates the description column by its first two words.

Tests: `tests/cli-help.test.ts` updated (15).
