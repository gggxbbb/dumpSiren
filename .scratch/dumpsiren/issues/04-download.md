# 04 — download 命令

**Status:** done

**What to build:** `dumpsiren download <target...>` resolves each Target with apt semantics — exact CID (Song, then Album), glob when it contains `*`/`?`, otherwise fuzzy substring — always against both Song names and Album names, with Album hits expanding to their ordered track lists. All hits merge into one plan deduplicated by CID; the plan prints and waits for confirmation unless `-y`; a zero-match Target reports an apt-style "unable to locate" error without aborting the rest. `--song` / `--album` constrain the match space on collisions. Confirmed Songs download to `<dir>/<Album name>/<NN> - <Song name>.<ext>` (NN from the Album's track order; album-less Songs go to `_singles/` with no number), filesystem-illegal characters become `_`, existing files are skipped and reported unless `--force`, and a same-named `.lrc` sidecar downloads when `lyricUrl` exists unless `--no-lyric`. Audio is stored bit-identical, no transcoding. Default dir `./siren-library`.

**Blocked by:** 02 — sync 命令

**Status:** ready-for-agent

- [x] CID, glob, and fuzzy Targets all resolve; an Album Target expands to its full ordered track list
- [x] Merged plan deduplicates by CID, prints, and requires confirmation unless `-y`
- [x] Zero-match Target errors clearly and does not abort the remaining plan
- [x] Files land in the Album/NN layout with sanitized names; album-less Songs under `_singles/`
- [x] Existing files are skipped by default and re-downloaded with `--force`
- [x] `.lrc` sidecar appears when lyrics exist, suppressed by `--no-lyric`
- [x] Tests: Target resolution against a seeded test database (all match modes, expansion, dedupe, zero-match); file layout / skip / sidecar against a real temp directory with mocked HTTP
