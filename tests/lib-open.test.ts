import { describe, expect, it } from "vitest";
import { openCommandFor } from "../src/lib/open.js";

describe("openCommandFor", () => {
  it("uses `open` on darwin", () => {
    expect(openCommandFor("darwin", "http://127.0.0.1:7878")).toEqual({
      cmd: "open",
      args: ["http://127.0.0.1:7878"],
    });
  });

  it("uses `cmd /c start` on win32 (start is a builtin, not an executable)", () => {
    expect(openCommandFor("win32", "http://127.0.0.1:7878")).toEqual({
      cmd: "cmd",
      args: ["/c", "start", "", "http://127.0.0.1:7878"],
    });
  });

  it("uses `xdg-open` on linux", () => {
    expect(openCommandFor("linux", "http://127.0.0.1:7878")).toEqual({
      cmd: "xdg-open",
      args: ["http://127.0.0.1:7878"],
    });
  });

  it("returns null for platforms without a standard opener", () => {
    expect(openCommandFor("freebsd", "http://127.0.0.1:7878")).toBeNull();
  });
});
