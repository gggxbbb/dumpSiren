import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  configPath,
  expandHome,
  isConfigKey,
  loadConfig,
  unsetConfig,
  writeConfig,
} from "../src/lib/config.js";

describe("config storage", () => {
  let dir: string;
  let saved: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-config-"));
    saved = process.env.DUMPSIREN_CONFIG;
    process.env.DUMPSIREN_CONFIG = join(dir, "config.json");
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.DUMPSIREN_CONFIG;
    else process.env.DUMPSIREN_CONFIG = saved;
    rmSync(dir, { recursive: true, force: true });
  });

  it("configPath honors $DUMPSIREN_CONFIG", () => {
    expect(configPath()).toBe(join(dir, "config.json"));
  });

  it("loads an empty config when the file is missing or malformed", () => {
    expect(loadConfig()).toEqual({});
    writeFileSync(configPath(), "{ not json", "utf8");
    expect(loadConfig()).toEqual({});
    writeFileSync(configPath(), "42", "utf8");
    expect(loadConfig()).toEqual({});
  });

  it("round-trips written values and ignores unknown keys / empty values", () => {
    writeConfig({ dir: "~/music", ffmpeg: "/opt/ffmpeg" });
    const raw = JSON.parse(readFileSync(configPath(), "utf8")) as Record<string, unknown>;
    // the file stores the raw value; loadConfig reports it home-expanded
    expect(raw).toEqual({ dir: "~/music", ffmpeg: "/opt/ffmpeg" });

    // a hand-edited file with junk is read defensively
    writeFileSync(
      configPath(),
      JSON.stringify({ dir: "~/music", ffmpeg: "", bogus: "x", db: "  " }),
      "utf8",
    );
    expect(loadConfig()).toEqual({ dir: join(homedir(), "music") });
  });

  it("writeConfig merges instead of replacing", () => {
    writeConfig({ dir: "~/music" });
    writeConfig({ ffmpeg: "/opt/ffmpeg" });
    expect(loadConfig()).toEqual({ dir: join(homedir(), "music"), ffmpeg: "/opt/ffmpeg" });
  });

  it("unsetConfig removes exactly one key", () => {
    writeConfig({ dir: "~/music", ffmpeg: "/opt/ffmpeg" });
    unsetConfig("dir");
    expect(loadConfig()).toEqual({ ffmpeg: "/opt/ffmpeg" });
    expect(Object.keys(JSON.parse(readFileSync(configPath(), "utf8")) as object)).toEqual(["ffmpeg"]);
  });

  it("set/unset preserves untouched stored values verbatim (no absolutization leak)", () => {
    // Regression: merging against loadConfig() would bake the current $HOME
    // into untouched relative or ~/ values in the file.
    writeFileSync(configPath(), JSON.stringify({ dir: "music", db: "~/mirror.db" }), "utf8");
    writeConfig({ ffmpeg: "/opt/ffmpeg" });
    expect(JSON.parse(readFileSync(configPath(), "utf8"))).toEqual({
      dir: "music",
      db: "~/mirror.db",
      ffmpeg: "/opt/ffmpeg",
    });
    unsetConfig("ffmpeg");
    expect(JSON.parse(readFileSync(configPath(), "utf8"))).toEqual({ dir: "music", db: "~/mirror.db" });
  });

  it("isConfigKey accepts only db | dir | ffmpeg", () => {
    expect(isConfigKey("db")).toBe(true);
    expect(isConfigKey("dir")).toBe(true);
    expect(isConfigKey("ffmpeg")).toBe(true);
    expect(isConfigKey("port")).toBe(false);
    expect(isConfigKey("")).toBe(false);
  });

  it("expandHome expands leading ~/ (and bare ~) like a shell would", () => {
    expect(expandHome("~/Music")).toBe(join(homedir(), "Music"));
    expect(expandHome("~")).toBe(homedir());
    expect(expandHome("/abs/path")).toBe("/abs/path");
    expect(expandHome("~/")).toBe(homedir());
  });

  it("loadConfig expands ~ in stored values", () => {
    writeFileSync(configPath(), JSON.stringify({ dir: "~/Music", ffmpeg: "/opt/ffmpeg" }), "utf8");
    expect(loadConfig()).toEqual({ dir: join(homedir(), "Music"), ffmpeg: "/opt/ffmpeg" });
  });
});
