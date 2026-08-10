# 08 — 音频元数据与专辑封面

**What to build:** Downloaded wav files carry embedded metadata and the Album directory carries its cover. After a Song's audio lands, the downloader appends an ID3v2.3 tag in an `id3 ` RIFF chunk at end of file (the foobar2000/JRiver convention for wav tagging, readable by VLC): title (TIT2), artists (TPE1), Album name (TALB), track number (TRCK), Album cover image (APIC, JPEG/PNG per source), and lyrics (USLT, the .lrc text when SIREN has them). The Album's cover file is also saved once per Album directory as `cover.<ext>`. All metadata work is best-effort: a failed cover fetch, lyric fetch, or tag write never fails the download itself. Fact established by inspection: SIREN wavs ship with zero metadata (only JUNK/fmt/data chunks). `--no-tags` disables embedding; cover file follows the same flag.

**Blocked by:** 04 — download 命令 (sequenced after 06 to avoid concurrent edits to the downloader module)

**Status:** ready-for-agent

- [ ] A downloaded wav parses as valid RIFF with an appended `id3 ` chunk; RIFF size field is updated; audio bytes are untouched
- [ ] Tag frames contain the Song's title, artists, Album name, and track number
- [ ] APIC holds the Album cover bytes; USLT holds the lyric text when a lyric was fetched
- [ ] The Album directory contains `cover.<ext>` (downloaded once, skipped when present)
- [ ] Songs without an Album get tags minus album/cover frames; songs without lyrics get no USLT
- [ ] Any metadata failure (cover 404, lyric 404, malformed bytes) leaves the download status `downloaded`
- [ ] `--no-tags` skips both the id3 chunk and the cover file
- [ ] Server-triggered downloads gain the same behavior without code changes to the server
- [ ] Tests: hand-built minimal wav buffers in memory — parse the written tag structure back and assert chunk placement, size field, and frame contents; cover/tag failures simulated with a scripted fetch and asserted non-fatal
