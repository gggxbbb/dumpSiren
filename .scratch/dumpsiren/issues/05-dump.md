# 05 — dump 命令

**What to build:** `dumpsiren dump --format json|csv|xml` exports a flat library view — one row per Song with the Album expanded (`albumCid`, `albumName`), `trackNumber`, `sourceUrl`, `lyricUrl`, and `hasMv` — to stdout or `--out FILE`. JSON is an array of these objects; CSV flattens the same shape (artists joined with `;`, proper quoting); XML nests it under `<songs><song>` with correct escaping. `--album <cid>` restricts the export to one Album.

**Blocked by:** 02 — sync 命令

**Status:** ready-for-agent

- [ ] All three formats emit the same flat library-view rows from fixture data
- [ ] CSV quoting and XML escaping survive names containing commas, quotes, ampersands, and CJK
- [ ] Output defaults to stdout; `--out` writes a file
- [ ] `--album <cid>` limits rows to that Album's Songs
- [ ] Tests: renderers verified against known fixture rows including the escaping cases above
