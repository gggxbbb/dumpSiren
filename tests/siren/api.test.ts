import { afterEach, describe, expect, it, vi } from "vitest";
import { createSirenApi } from "../../src/siren/api.js";

/** Scripted HEAD fetch: url → Response factory; records method per call. */
function scriptedHead(handlers: Record<string, () => Response>) {
  const calls: { url: string; method?: string }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method });
    const handler = handlers[url];
    if (!handler) return new Response(null, { status: 404 });
    return handler();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const AUDIO_URL = "https://cdn.example.com/20260809/song.wav";

describe("probeAudioSize", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the Content-Length of a HEAD request", async () => {
    const { fetchImpl, calls } = scriptedHead({
      [AUDIO_URL]: () =>
        new Response(null, { status: 200, headers: { "content-length": "55601068" } }),
    });
    vi.stubGlobal("fetch", fetchImpl);

    await expect(createSirenApi().probeAudioSize(AUDIO_URL)).resolves.toBe(55_601_068);
    expect(calls).toEqual([{ url: AUDIO_URL, method: "HEAD" }]);
  });

  it("returns null for non-OK responses and absent/garbage Content-Length", async () => {
    const { fetchImpl } = scriptedHead({
      [AUDIO_URL]: () => new Response(null, { status: 403 }),
      [`${AUDIO_URL}/no-length`]: () => new Response(null, { status: 200 }),
      [`${AUDIO_URL}/garbage`]: () =>
        new Response(null, { status: 200, headers: { "content-length": "abc" } }),
    });
    vi.stubGlobal("fetch", fetchImpl);
    const api = createSirenApi();

    expect(await api.probeAudioSize(AUDIO_URL)).toBeNull();
    expect(await api.probeAudioSize(`${AUDIO_URL}/no-length`)).toBeNull();
    expect(await api.probeAudioSize(`${AUDIO_URL}/garbage`)).toBeNull();
  });

  it("returns null when the probe itself fails (network error, timeout), never throws", async () => {
    const { fetchImpl } = scriptedHead({
      [AUDIO_URL]: () => {
        throw new Error("connection reset");
      },
    });
    vi.stubGlobal("fetch", fetchImpl);

    await expect(createSirenApi().probeAudioSize(AUDIO_URL)).resolves.toBeNull();
  });
});
