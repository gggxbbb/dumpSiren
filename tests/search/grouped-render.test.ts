import { describe, expect, it } from "vitest";
import { groupByAlbum } from "../../src/interactive.js";
import { formatGroupedResults } from "../../src/search/grouped-render.js";
import type { LibraryRow } from "../../src/types.js";

const row = (over: Partial<LibraryRow>): LibraryRow => ({
  cid: "?",
  name: "?",
  artists: [],
  albumCid: null,
  albumName: null,
  trackNumber: null,
  sourceUrl: null,
  lyricUrl: null,
  hasMv: false,
  ...over,
});

describe("formatGroupedResults", () => {
  it("renders an album group: cover slot, header, and track-numbered song lines", () => {
    const groups = groupByAlbum([
      row({
        cid: "101",
        name: "Beta",
        artists: ["塞壬唱片-MSR", "Obadiah Brown-Beach"],
        albumCid: "A1",
        albumName: "Fluffy OST",
        trackNumber: 2,
      }),
      row({
        cid: "100",
        name: "Alpha",
        artists: ["塞壬唱片-MSR", "Obadiah Brown-Beach"],
        albumCid: "A1",
        albumName: "Fluffy OST",
        trackNumber: 1,
      }),
    ]);
    const text = formatGroupedResults(groups, (g) => `<COVER:${g.key}>`);
    expect(text).toBe(
      [
        "<COVER:A1>",
        "Fluffy OST — 塞壬唱片-MSR, Obadiah Brown-Beach",
        "  100  01. Alpha — 塞壬唱片-MSR, Obadiah Brown-Beach",
        "  101  02. Beta — 塞壬唱片-MSR, Obadiah Brown-Beach",
      ].join("\n"),
    );
  });

  it("sorts songs by trackNumber within a group regardless of input order", () => {
    const groups = groupByAlbum([
      row({ cid: "2", name: "B", artists: ["MSR"], albumCid: "A1", albumName: "OST", trackNumber: 2 }),
      row({ cid: "1", name: "A", artists: ["MSR"], albumCid: "A1", albumName: "OST", trackNumber: 1 }),
      row({ cid: "3", name: "C", artists: ["MSR"], albumCid: "A1", albumName: "OST", trackNumber: null }),
    ]);
    const text = formatGroupedResults(groups);
    const lines = text.split("\n");
    expect(lines.indexOf("  1  01. A — MSR")).toBeLessThan(lines.indexOf("  2  02. B — MSR"));
    expect(lines.indexOf("  2  02. B — MSR")).toBeLessThan(lines.indexOf("  3  C — MSR"));
  });

  it("omits the NN prefix when trackNumber is null", () => {
    const groups = groupByAlbum([
      row({ cid: "200", name: "Solo", artists: ["MSR"], albumCid: "A1", albumName: "OST" }),
    ]);
    expect(formatGroupedResults(groups)).toContain("  200  Solo — MSR");
  });

  it("renders the singles group without a cover and never consults coverFor", () => {
    const groups = groupByAlbum([
      row({ cid: "100", name: "Alpha", artists: ["MSR"], albumCid: "A1", albumName: "Fluffy OST", trackNumber: 1 }),
      row({ cid: "200", name: "Solo", artists: ["MSR"] }),
    ]);
    let consulted = false;
    const text = formatGroupedResults(groups, (g) => {
      if (g.key === "singles") consulted = true;
      return `<COVER:${g.key}>`;
    });
    expect(consulted).toBe(false);
    expect(text).not.toContain("<COVER:singles>");
    // album group first (its first song appears first in input), blank line between groups
    expect(text).toBe(
      [
        "<COVER:A1>",
        "Fluffy OST — MSR",
        "  100  01. Alpha — MSR",
        "",
        "Singles",
        "  200  Solo — MSR",
      ].join("\n"),
    );
  });

  it("skips the cover line when coverFor returns null", () => {
    const groups = groupByAlbum([
      row({ cid: "100", name: "Alpha", artists: ["MSR"], albumCid: "A1", albumName: "Fluffy OST", trackNumber: 1 }),
    ]);
    const text = formatGroupedResults(groups, () => null);
    expect(text).toBe(["Fluffy OST — MSR", "  100  01. Alpha — MSR"].join("\n"));
  });

  it("defaults to no covers when coverFor is omitted", () => {
    const groups = groupByAlbum([
      row({ cid: "100", name: "Alpha", artists: ["MSR"], albumCid: "A1", albumName: "Fluffy OST", trackNumber: 1 }),
    ]);
    expect(formatGroupedResults(groups)).not.toContain("COVER");
  });

  it("drops the artists suffix for a song with no artists", () => {
    const groups = groupByAlbum([row({ cid: "7", name: "Untitled", artists: [] })]);
    expect(formatGroupedResults(groups)).toBe(["Singles", "  7  Untitled"].join("\n"));
  });

  it("keeps group order by first appearance in the input (relevance order)", () => {
    const groups = groupByAlbum([
      row({ cid: "1", name: "A", artists: ["MSR"], albumCid: "B2", albumName: "Second", trackNumber: 1 }),
      row({ cid: "2", name: "B", artists: ["MSR"], albumCid: "A1", albumName: "First", trackNumber: 1 }),
    ]);
    const text = formatGroupedResults(groups);
    expect(text.indexOf("Second — MSR")).toBeLessThan(text.indexOf("First — MSR"));
  });
});
