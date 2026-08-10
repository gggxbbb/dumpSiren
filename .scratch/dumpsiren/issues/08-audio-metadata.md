# 08 — 音频封装与元数据（FLAC 优先）

**Status:** done

**What to build:** The download pipeline becomes FLAC-preferred (ADR-0004). When ffmpeg is resolvable — an explicit `--ffmpeg <path>` winning over PATH lookup — each Song's downloaded wav is converted through ffmpeg to FLAC at the same layout path with a `.flac` extension, with metadata written natively by ffmpeg: Vorbis comments for title, artists, Album name, track number, and lyrics (when SIREN has them), plus the Album cover attached as a picture. The Album directory also keeps `cover.<ext>` (fetched once, skipped when present), and the `.lrc` sidecar continues to be written on both paths.

When ffmpeg is not available the command falls back without failing: the wav is stored **bit-identical and untouched**, and metadata lives in sidecars — a per-Song `<basename>.json` (cid, name, artists, albumCid, albumName, trackNumber), the `.lrc` lyric sidecar, and the Album `cover.<ext>`. No hand-rolled in-wav tag writer exists on either path (ADR-0004).

All auxiliary work (cover fetch, lyric fetch, metadata sidecar write) is best-effort on both paths: a failure there never fails the download itself. Skip-existing checks the effective target for the resolved mode; `targetPath` gains a format parameter, and `.flac`/`.wav` are interchangeable targets for the same Song. `--no-lyric` still suppresses lyric sidecars; lyric absence drops the lyrics Vorbis comment on the FLAC path.

**Blocked by:** 04 — download 命令 (sequenced after 06 to avoid concurrent edits to the downloader module)

**Status:** ready-for-agent

- [x] With a (scripted or real) ffmpeg available, a download produces `<Album>/<NN> - <Name>.flac` containing the title/artist/album/track metadata (verify via ffprobe/ffmpeg -i output or by parsing the Vorbis comment block)
- [x] Lyrics land in the FLAC Vorbis comments when a lyric exists; the cover is attached as a picture
- [x] Without ffmpeg, the wav lands bit-identical (byte-equal to the fetched bytes) plus a `<basename>.json` sidecar with cid/name/artists/albumCid/albumName/trackNumber
- [x] The fallback never errors just because ffmpeg is missing; the FLAC path errors clearly only when ffmpeg resolution succeeds but the conversion itself fails
- [x] The Album directory contains `cover.<ext>` on both paths (downloaded once, skipped when present)
- [x] Any cover/lyric/sidecar failure leaves the download status `downloaded`
- [x] Skip-existing treats `.flac` and `.wav` as interchangeable targets both ways (ADR-0004); re-running with `--force` re-downloads and converts
- [x] `--ffmpeg <path>` is honored over PATH resolution; a bogus explicit path errors clearly
- [x] Server-triggered downloads use the same pipeline (wav fallback unless the server host has ffmpeg) without server code changes
- [x] Tests: ffmpeg resolution order (--ffmpeg > PATH > none) and conversion invocation tested with a scripted spawn — no real ffmpeg required; fallback path asserts byte-identical wav + JSON sidecar contents; cover/lyric failures simulated and asserted non-fatal
