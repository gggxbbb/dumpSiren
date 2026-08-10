# 0004. Optional FLAC conversion via user-supplied ffmpeg

The downloader supports an opt-in `--format flac` that converts the downloaded PCM wav to FLAC (lossless, ~half the size) with metadata written natively by ffmpeg (Vorbis comments + attached picture). The wav path remains the default and stays bit-identical (ADR/spec: the mirror's first job is fidelity).

This deliberately reverses the original "no transcoding, no ffmpeg" scope exclusion — but only as an **opt-in**, and only via an **external ffmpeg resolved from `--ffmpeg <path>` or PATH**, never a bundled binary. A bundled ffmpeg (ffmpeg-static) was rejected: ~70MB of platform binaries and a postinstall GitHub download would bloat the npx install and break in restricted networks. When neither source yields ffmpeg, the command fails with a clear error.

Consequences: the wav path's hand-rolled ID3-in-wav tagging (ticket 08) exists precisely because the default path cannot lean on ffmpeg; the FLAC path must not grow a second metadata writer.
