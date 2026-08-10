# 09 — 可恢复下载（.part 中间态）

**Status:** done

**What to build:** Downloads become resumable, aria2-style. While a Song's audio is in flight it lands in `<final name>.part`, accompanied by a small control file `<final name>.part.json` recording the source URL and the total Content-Length (verified fact: the SIREN CDN answers Range requests with 206, so true resume works). A restarted run finds the pair and resumes with `Range: bytes=<current size>-`; a 206 appends, while a 200 (server ignored the range) or a URL/size mismatch discards the partial file and starts over. On completion the payload is finalized — wav mode renames the `.part` to the final name; FLAC mode feeds it to ffmpeg and deletes it — and the control file is removed. A crash at any point therefore never leaves a truncated file at the final path, and the next run picks up where it stopped. Resume state survives `--force` semantics unchanged: `--force` ignores final files but still resumes a live `.part` (the partial is progress, not a completed download).

**Blocked by:** 08 — 音频封装与元数据（FLAC 优先）(same module ownership; keep the pipeline changes sequential)

**Status:** done

- [x] An interrupted download leaves `<final>.part` + `<final>.part.json` and nothing at the final path
- [x] A restarted run resumes from the partial size via Range (verify the outgoing request carries `Range: bytes=N-` and the response is 206) and finalizes correctly
- [x] A 200 answer to the resume request (range ignored) restarts the file from zero without corrupting anything
- [x] A `.part.json` whose URL no longer matches the Song's current sourceUrl discards the partial and starts fresh
- [x] Finalization is atomic: the final filename only ever appears complete (rename, or delete-after-conversion on the FLAC path)
- [x] The control file is removed on success; a completed Song has neither `.part` nor `.part.json` left behind
- [x] Skip-existing still wins over resume: a present final file is reported `skipped` even if a stray `.part` exists (and the stray is left for the user)
- [x] Server-triggered downloads resume the same way without server code changes
- [x] Tests: scripted fetchImpl simulating interruption (throws mid-stream after N bytes), then a second call asserting the Range header, 206 append, and correct final bytes; the 200-restart and URL-mismatch cases; control-file lifecycle
