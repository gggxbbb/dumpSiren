import { mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runConfig } from "../src/cli/commands/config.js";
import { createUI, type UI } from "../src/cli/presentation/index.js";
import { loadConfig } from "../src/lib/config.js";
import { MemoryStream } from "./presentation/helpers.js";

describe("runConfig", () => {
  let dir: string;
  let saved: string | undefined;
  let out: MemoryStream;
  let err: MemoryStream;
  let ui: UI;
  let savedExitCode: typeof process.exitCode;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dumpsiren-cli-config-"));
    saved = process.env.DUMPSIREN_CONFIG;
    process.env.DUMPSIREN_CONFIG = join(dir, "config.json");
    out = new MemoryStream();
    err = new MemoryStream();
    ui = createUI({ out, err, caps: { interactive: false, prompts: false, color: false, unicode: true } });
    savedExitCode = process.exitCode;
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = savedExitCode;
    if (saved === undefined) delete process.env.DUMPSIREN_CONFIG;
    else process.env.DUMPSIREN_CONFIG = saved;
    rmSync(dir, { recursive: true, force: true });
  });

  it("set persists a value; get reads it back on stdout", () => {
    runConfig({ action: "set", key: "ffmpeg", value: "/opt/ffmpeg" }, ui);
    expect(loadConfig()).toEqual({ ffmpeg: "/opt/ffmpeg" });
    expect(err.text).toContain("config ffmpeg = /opt/ffmpeg");
    // get is result data → stdout, pristine
    out.chunks.length = 0;
    err.chunks.length = 0;
    runConfig({ action: "get", key: "ffmpeg" }, ui);
    expect(out.text).toBe("/opt/ffmpeg\n");
    expect(err.text).toBe("");
  });

  it("get with no key lists every stored value as key=value", () => {
    runConfig({ action: "set", key: "dir", value: "~/music" }, ui);
    runConfig({ action: "set", key: "ffmpeg", value: "/opt/ffmpeg" }, ui);
    out.chunks.length = 0;
    runConfig({ action: "get" }, ui);
    // values are reported home-expanded (effective form), like the CLI resolves them
    expect(out.text.split("\n").sort()).toEqual([
      "",
      `dir=${join(homedir(), "music")}`,
      "ffmpeg=/opt/ffmpeg",
    ]);
  });

  it("get of an unset key is a muted note, not an error", () => {
    runConfig({ action: "get", key: "db" }, ui);
    expect(process.exitCode).toBeUndefined();
    expect(out.text).toBe("");
    expect(err.text).toContain("db is not set");
  });

  it("rejects unknown keys and missing values as exit-1 errors", () => {
    runConfig({ action: "get", key: "port" }, ui);
    expect(process.exitCode).toBe(1);
    expect(err.text).toContain('unknown config key "port"');

    process.exitCode = undefined;
    err.chunks.length = 0;
    runConfig({ action: "set", key: "dir" }, ui);
    expect(process.exitCode).toBe(1);
    expect(err.text).toContain("missing value for dir");

    process.exitCode = undefined;
    err.chunks.length = 0;
    runConfig({ action: "set", key: "port", value: "1" }, ui);
    expect(process.exitCode).toBe(1);
  });

  it("unset removes a stored key and is a no-op note when already absent", () => {
    runConfig({ action: "set", key: "dir", value: "~/music" }, ui);
    runConfig({ action: "unset", key: "dir" }, ui);
    expect(loadConfig()).toEqual({});
    expect(err.text).toContain("config dir removed");

    err.chunks.length = 0;
    runConfig({ action: "unset", key: "dir" }, ui);
    expect(err.text).toContain("dir is not set");
    expect(process.exitCode).toBeUndefined();
  });
});
