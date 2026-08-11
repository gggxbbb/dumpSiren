"use strict";

/*
 * dumpSiren web console (ADR-0003: hand-written vanilla JS, no build step).
 * Talks to the hono server in src/server/server.ts:
 *   GET  /api/search?q=&limit=   ranked FTS hits
 *   POST /api/sync               start full-refresh sync (202 | 409)
 *   GET  /api/sync/progress      SSE: data {phase,fetched,total}, event:done
 *   POST /api/download {cid}     per-Song download
 *   GET  /api/status             {songs:[{cid,downloaded}]}
 *   GET  /api/dump?format=       json|csv|xml export
 *   GET  /library/<path>         static audio with Range support
 */

const SEARCH_LIMIT = 50;

/** CIDs confirmed on disk by /api/status (or a successful download). */
const downloaded = new Set();
/** Hits from the last search — needed to build /library URLs at play time. */
const hitsByCid = new Map();
/** The inline player row currently open in the table, if any. */
let playerRow = null;
/** CID whose player row is open, for toggle-off. */
let playerCid = null;

const els = {
  syncBtn: document.getElementById("sync-btn"),
  syncProgress: document.getElementById("sync-progress"),
  syncText: document.getElementById("sync-text"),
  searchForm: document.getElementById("search-form"),
  searchInput: document.getElementById("search-input"),
  searchBtn: document.getElementById("search-btn"),
  errorLine: document.getElementById("error-line"),
  resultsNote: document.getElementById("results-note"),
  results: document.getElementById("results"),
  resultsBody: document.getElementById("results-body"),
  resultsEmpty: document.getElementById("results-empty"),
};

function showError(message) {
  els.errorLine.textContent = message;
  els.errorLine.hidden = false;
}

function clearError() {
  els.errorLine.hidden = true;
  els.errorLine.textContent = "";
}

/** Read a JSON response, surfacing the server's error field when not ok. */
async function fetchJson(url, options) {
  const response = await fetch(url, options);
  let body = null;
  try {
    body = await response.json();
  } catch {
    // non-JSON body — handled via response.ok below
  }
  if (!response.ok) {
    const detail = body && typeof body.error === "string" ? body.error : `HTTP ${response.status}`;
    const error = new Error(detail);
    error.status = response.status;
    throw error;
  }
  return body;
}

// --- /library URL construction (mirrors targetPath in the downloader) ------

/** Same illegal-character rule as the server: \/:*?"<>| become _. */
function sanitize(name) {
  return name.replace(/[\\/:*?"<>|]/g, "_");
}

/** Audio extension from the Song's sourceUrl, ".bin" when unknown (mirrors server extensionOf). */
function extOf(sourceUrl) {
  if (!sourceUrl) return ".bin";
  try {
    const path = new URL(sourceUrl).pathname;
    const dot = path.lastIndexOf(".");
    return dot > path.lastIndexOf("/") ? path.slice(dot) : ".bin";
  } catch {
    return ".bin";
  }
}

/**
 * Library layout: `<Album>/<NN> - <Name><ext>`, or `_singles/<Name><ext>`
 * for album-less Songs. Each path segment is URI-encoded.
 */
function libraryUrl(hit, ext) {
  const segments = hit.albumName
    ? [
        sanitize(hit.albumName),
        `${String(hit.trackNumber ?? 0).padStart(2, "0")} - ${sanitize(hit.name)}${ext}`,
      ]
    : ["_singles", `${sanitize(hit.name)}${ext}`];
  return "/library/" + segments.map(encodeURIComponent).join("/");
}

// --- downloaded state -------------------------------------------------------

async function refreshStatus() {
  try {
    const body = await fetchJson("/api/status");
    downloaded.clear();
    for (const song of body.songs) {
      if (song.downloaded) downloaded.add(song.cid);
    }
    // badges on visible rows follow the fresh state
    for (const row of els.resultsBody.querySelectorAll("tr[data-cid]")) {
      renderActionCell(row, row.dataset.cid);
    }
  } catch (err) {
    showError(`获取下载状态失败：${err.message}`);
  }
}

// --- browse (full library) --------------------------------------------------

/** Fetch the whole library and render the first SEARCH_LIMIT rows. */
async function browse() {
  clearError();
  closePlayer();
  try {
    const body = await fetchJson("/api/library");
    // library rows carry their own downloaded flag — seed the badge set
    downloaded.clear();
    for (const song of body.songs) {
      if (song.downloaded) downloaded.add(song.cid);
    }
    const total = body.songs.length;
    renderResults(body.songs.slice(0, SEARCH_LIMIT), {
      note: `共 ${total} 首，显示前 ${Math.min(total, SEARCH_LIMIT)} 首 — 搜索以精确查找`,
    });
  } catch (err) {
    showError(`加载曲库失败：${err.message}`);
  }
}

// --- search -----------------------------------------------------------------

async function runSearch(event) {
  event.preventDefault();
  const q = els.searchInput.value.trim();
  if (!q) {
    await browse(); // empty query = browse the whole library
    return;
  }
  clearError();
  closePlayer();
  els.searchBtn.disabled = true;
  try {
    const body = await fetchJson(`/api/search?q=${encodeURIComponent(q)}&limit=${SEARCH_LIMIT}`);
    const hits = body.hits.slice(0, SEARCH_LIMIT);
    renderResults(hits, {
      note:
        body.total > hits.length
          ? `共 ${body.total} 条结果，显示前 ${hits.length} 条 — 搜索更精确的关键词以缩小范围`
          : undefined,
    });
  } catch (err) {
    showError(`搜索失败：${err.message}`);
  } finally {
    els.searchBtn.disabled = false;
  }
}

function renderResults(hits, options = {}) {
  hitsByCid.clear();
  els.resultsBody.textContent = "";
  for (const hit of hits) hitsByCid.set(hit.cid, hit);

  for (const hit of hits) {
    const row = document.createElement("tr");
    row.dataset.cid = hit.cid;

    const cid = document.createElement("td");
    cid.textContent = hit.cid;
    cid.className = "cid";

    const name = document.createElement("td");
    name.textContent = hit.name;

    const artists = document.createElement("td");
    artists.textContent = hit.artists.join(" / ");

    const album = document.createElement("td");
    album.textContent = hit.albumName ?? "—";

    const actions = document.createElement("td");
    actions.className = "actions";

    row.append(cid, name, artists, album, actions);
    renderActionCell(row, hit.cid);
    els.resultsBody.append(row);
  }

  els.results.hidden = hits.length === 0;
  els.resultsEmpty.hidden = hits.length !== 0;
  els.resultsNote.hidden = !options.note;
  els.resultsNote.textContent = options.note ?? "";
}

/** Rebuild the action cell (badge + play, or download button) for one row. */
function renderActionCell(row, cid) {
  const cell = row.querySelector(".actions");
  cell.textContent = "";

  if (downloaded.has(cid)) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = "已下载";

    const play = document.createElement("button");
    play.type = "button";
    play.textContent = playerCid === cid ? "收起" : "播放";
    play.addEventListener("click", () => togglePlayer(row, cid));

    cell.append(badge, play);
    return;
  }

  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "下载";
  button.addEventListener("click", () => downloadSong(cid, button));
  cell.append(button);
}

// --- per-Song download --------------------------------------------------------

async function downloadSong(cid, button) {
  clearError();
  button.disabled = true;
  button.textContent = "下载中…";
  try {
    const body = await fetchJson("/api/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cid }),
    });
    const result = body.result;
    if (result.status === "failed") {
      showError(`下载失败（CID ${cid}）：${result.error ?? "未知错误"}`);
      button.disabled = false;
      button.textContent = "下载";
      return;
    }
    // downloaded | skipped — either way the file is on disk now
    downloaded.add(cid);
    const row = els.resultsBody.querySelector(`tr[data-cid="${CSS.escape(cid)}"]`);
    if (row) renderActionCell(row, cid);
  } catch (err) {
    showError(`下载失败（CID ${cid}）：${err.message}`);
    button.disabled = false;
    button.textContent = "下载";
  }
}

// --- inline playback ----------------------------------------------------------

function closePlayer() {
  if (playerRow) playerRow.remove();
  playerRow = null;
  playerCid = null;
}

function togglePlayer(row, cid) {
  if (playerCid === cid) {
    closePlayer();
    renderActionCell(row, cid);
    return;
  }
  const previousCid = playerCid;
  closePlayer();
  if (previousCid !== null) {
    const previous = els.resultsBody.querySelector(`tr[data-cid="${CSS.escape(previousCid)}"]`);
    if (previous) renderActionCell(previous, previousCid);
  }

  const hit = hitsByCid.get(cid);
  if (!hit) return;

  // FLAC-preferred downloads (ADR-0004) and plain wav coexist on disk:
  // try the sourceUrl extension first, then the alternates, once each.
  const exts = [extOf(hit.sourceUrl), ".flac", ".wav"].filter(
    (ext, index, all) => all.indexOf(ext) === index,
  );

  const audio = document.createElement("audio");
  audio.controls = true;
  audio.preload = "metadata";
  let attempt = 0;
  audio.addEventListener("error", () => {
    attempt += 1;
    if (attempt < exts.length) {
      audio.src = libraryUrl(hit, exts[attempt]);
    } else {
      showError(`无法播放（CID ${cid}）：音频文件不可用。`);
    }
  });
  audio.src = libraryUrl(hit, exts[0]);

  const label = document.createElement("span");
  label.className = "player-label";
  label.textContent = hit.albumName
    ? `${hit.albumName} · ${hit.name}`
    : hit.name;

  const cell = document.createElement("td");
  cell.colSpan = 5;
  cell.append(label, audio);

  playerRow = document.createElement("tr");
  playerRow.className = "player-row";
  playerRow.append(cell);
  row.after(playerRow);
  playerCid = cid;

  renderActionCell(row, cid);
  audio.play().catch(() => {}); // autoplay may be blocked; controls remain
}

// --- sync with SSE progress ---------------------------------------------------

async function startSync() {
  clearError();
  els.syncBtn.disabled = true;
  els.syncProgress.hidden = false;
  els.syncProgress.removeAttribute("value"); // indeterminate until first frame
  els.syncText.textContent = "正在启动同步…";
  try {
    await fetchJson("/api/sync", { method: "POST" });
  } catch (err) {
    // 409 means a sync is already running — attach to its stream and watch
    if (err.status !== 409) {
      els.syncText.textContent = "";
      els.syncProgress.hidden = true;
      els.syncBtn.disabled = false;
      showError(`同步失败：${err.message}`);
      return;
    }
  }
  watchSync();
}

function watchSync() {
  const source = new EventSource("/api/sync/progress");

  source.onmessage = (event) => {
    const progress = JSON.parse(event.data);
    const phase = progress.phase === "albums" ? "专辑" : "歌曲";
    els.syncProgress.max = progress.total;
    els.syncProgress.value = progress.fetched;
    els.syncText.textContent = `正在同步${phase}：${progress.fetched} / ${progress.total}`;
  };

  source.addEventListener("done", (event) => {
    source.close();
    els.syncBtn.disabled = false;
    els.syncProgress.hidden = true;
    let payload = {};
    try {
      payload = JSON.parse(event.data);
    } catch {
      // keep default
    }
    if (payload.error) {
      els.syncText.textContent = "";
      showError(`同步失败：${payload.error}`);
    } else {
      els.syncText.textContent = payload.status === "idle" ? "" : "同步完成。";
    }
    // song set and sourceUrls may have changed — badges need a refresh
    void refreshStatus();
  });

  source.onerror = () => {
    // EventSource auto-retries; only surface a failure when the stream dies
    // for good (readyState CLOSED) while a sync was believed to be running.
    if (source.readyState === EventSource.CLOSED) {
      els.syncBtn.disabled = false;
      els.syncProgress.hidden = true;
      els.syncText.textContent = "";
      showError("同步进度连接中断。");
    }
  };
}

// --- wiring -------------------------------------------------------------------

els.searchForm.addEventListener("submit", runSearch);
els.syncBtn.addEventListener("click", startSync);
void browse();
