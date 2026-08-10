# 0004. FLAC-preferred download pipeline with sidecar fallback

`download` prefers FLAC: when ffmpeg is resolvable — `--ffmpeg <path>` first, then PATH — each downloaded PCM wav is piped through ffmpeg into FLAC (lossless, ~half the size) with metadata written natively by ffmpeg (Vorbis comments: title/artist/album/track/lyrics, plus the Album cover as attached picture).

When no ffmpeg is available, the command does NOT fail — it falls back to storing the **bit-identical wav plus sidecar metadata files**: the audio is never modified, and metadata lives beside it (per-Song JSON sidecar, `.lrc` lyric sidecar, Album `cover.jpg`).

This deliberately reverses the original "no transcoding, no ffmpeg" scope exclusion, but keeps the project ffmpeg-free: the binary is always user-supplied (`--ffmpeg` or PATH), never bundled. A bundled ffmpeg (ffmpeg-static) was rejected — ~70MB of platform binaries and a postinstall GitHub download would bloat the npx install and break in restricted networks.

Consequences:

- There is exactly one metadata writer per path: ffmpeg flags for FLAC, sidecar files for wav. No hand-rolled ID3-in-wav writer exists anywhere in the codebase (it was considered and dropped when the fallback moved to sidecars).
- The effective format of a library entry depends on the machine's ffmpeg availability, so downloaded-state checks and the library layout must treat `.flac` and `.wav` as interchangeable targets for the same Song.
