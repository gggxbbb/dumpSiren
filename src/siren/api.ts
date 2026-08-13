import ky from "ky";
import type {
  AlbumDetail,
  AlbumSummary,
  AlbumTrack,
  SirenApi,
  SongDetail,
  SongSummary,
} from "../types.js";

const BASE_URL = "https://monster-siren.hypergryph.com/api";
const USER_AGENT = "dumpsiren/0.3.0 (Monster Siren metadata mirror)";

const client = ky.create({
  prefixUrl: BASE_URL,
  retry: 2,
  timeout: 10_000,
  headers: { "User-Agent": USER_AGENT },
});

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
}

// Raw wire shapes — the upstream quirk: Album payloads spell `artistes`.
interface RawSongSummary {
  cid: string;
  name: string;
  albumCid: string | null;
  artists?: string[];
}

interface RawSongDetail extends RawSongSummary {
  sourceUrl?: string | null;
  lyricUrl?: string | null;
  mvUrl?: string | null;
  mvCoverUrl?: string | null;
}

interface RawAlbumSummary {
  cid: string;
  name: string;
  coverUrl: string;
  artistes?: string[];
}

interface RawAlbumTrack {
  cid: string;
  name: string;
  artistes?: string[];
}

interface RawAlbumDetail {
  cid: string;
  name: string;
  intro: string;
  belong: string;
  coverUrl: string;
  coverDeUrl: string;
  songs: RawAlbumTrack[];
}

/** Fetch one endpoint, unwrapping the {code,msg,data} envelope. */
async function getData<T>(path: string): Promise<T> {
  let envelope: Envelope<T>;
  try {
    envelope = await client.get(path).json<Envelope<T>>();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`SIREN API request failed (GET /api/${path}): ${reason}`);
  }
  if (envelope.code !== 0) {
    throw new Error(`SIREN API error ${envelope.code} (GET /api/${path}): ${envelope.msg}`);
  }
  return envelope.data;
}

function normalizeSongSummary(raw: RawSongSummary): SongSummary {
  return {
    cid: raw.cid,
    name: raw.name,
    albumCid: raw.albumCid ?? null,
    artists: raw.artists ?? [],
  };
}

/** Create the SDK-style client over the live SIREN API. */
export function createSirenApi(): SirenApi {
  return {
    async listSongs(): Promise<SongSummary[]> {
      const data = await getData<{ list: RawSongSummary[] }>("songs");
      return data.list.map(normalizeSongSummary);
    },

    async getSong(cid: string): Promise<SongDetail> {
      const raw = await getData<RawSongDetail>(`song/${encodeURIComponent(cid)}`);
      return {
        ...normalizeSongSummary(raw),
        sourceUrl: raw.sourceUrl ?? null,
        lyricUrl: raw.lyricUrl ?? null,
        mvUrl: raw.mvUrl ?? null,
        mvCoverUrl: raw.mvCoverUrl ?? null,
        // size probing is sync's job (HEAD on the CDN); a bare getSong carries no size
        sizeBytes: null,
      };
    },

    async listAlbums(): Promise<AlbumSummary[]> {
      const data = await getData<RawAlbumSummary[]>("albums");
      return data.map((raw) => ({
        cid: raw.cid,
        name: raw.name,
        coverUrl: raw.coverUrl,
        artists: raw.artistes ?? [],
      }));
    },

    async getAlbumDetail(cid: string): Promise<AlbumDetail> {
      const raw = await getData<RawAlbumDetail>(`album/${encodeURIComponent(cid)}/detail`);
      const songs: AlbumTrack[] = raw.songs.map((t) => ({
        cid: t.cid,
        name: t.name,
        artists: t.artistes ?? [],
      }));
      // The detail payload carries no album-level artist list; derive it from
      // the tracks so AlbumDetail.artists (frozen contract) stays populated.
      const artists = [...new Set(songs.flatMap((t) => t.artists))];
      return {
        cid: raw.cid,
        name: raw.name,
        coverUrl: raw.coverUrl,
        coverDeUrl: raw.coverDeUrl,
        intro: raw.intro,
        belong: raw.belong,
        artists,
        songs,
      };
    },

    // The CDN answers HEAD with Content-Length (verified against the live
    // res01.hycdn.cn host). A 10s timeout keeps a stalled probe from
    // blocking a sync pool runner; every failure degrades to null.
    async probeAudioSize(url: string): Promise<number | null> {
      try {
        const response = await fetch(url, {
          method: "HEAD",
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return null;
        const raw = response.headers.get("content-length");
        const n = raw === null ? NaN : Number(raw);
        return Number.isFinite(n) && n >= 0 ? n : null;
      } catch {
        return null;
      }
    },
  };
}
