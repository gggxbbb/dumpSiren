# 05 — Album-grouped browse

Type: task
Status: done

## Question

The console's browse view flattens ~900 Songs and truncates at 50 rows.

## Answer

`#results` is now a container div; browse groups every Song under its Album in
`<details>` sections (track order kept, album-less Songs under "单曲 (_singles)"),
first three albums open, album count in the note; search stays a flat table. Row
rendering extracted to `makeRow` and shared by both views; player/badge logic
now queries `#results` instead of a fixed tbody.

Tests: none (vanilla frontend, no test harness — verified via server /api/library
shape and manual smoke).
