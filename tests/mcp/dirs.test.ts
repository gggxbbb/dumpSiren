import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { absolutizeConfigPaths } from "../../src/lib/config.js";
import { resolveLibraryDir } from "../../src/mcp/dirs.js";

const HOME = join("/", "home", "tester");

describe("resolveLibraryDir", () => {
  const cases: {
    name: string;
    input: { dir?: string; configDir?: string };
    expected: string;
  }[] = [
    {
      name: "explicit absolute dir wins over config and default",
      input: { dir: "/mnt/external/music", configDir: "/elsewhere" },
      expected: "/mnt/external/music",
    },
    {
      name: "explicit ~/ dir expands against the injected home",
      input: { dir: "~/music", configDir: "/elsewhere" },
      expected: join(HOME, "music"),
    },
    {
      name: "explicit bare ~ is the home directory",
      input: { dir: "~" },
      expected: HOME,
    },
    {
      name: "config dir wins over the built-in default",
      input: { configDir: "/config/library" },
      expected: "/config/library",
    },
    {
      name: "built-in default is <home>/siren-library",
      input: {},
      expected: join(HOME, "siren-library"),
    },
  ];

  for (const { name, input, expected } of cases) {
    it(name, () => {
      expect(resolveLibraryDir({ ...input, home: HOME })).toBe(expected);
    });
  }

  const rejected: { name: string; dir: string }[] = [
    { name: "a plain relative path", dir: "music" },
    { name: "a ./-relative path", dir: "./siren-library" },
    { name: "a ../-relative path", dir: "../elsewhere" },
  ];

  for (const { name, dir } of rejected) {
    it(`rejects ${name} with an explanation`, () => {
      expect(() => resolveLibraryDir({ dir, home: HOME })).toThrow(/absolute|~\//);
    });
  }
});

describe("absolutizeConfigPaths", () => {
  it("resolves relative db and dir against the injected home", () => {
    expect(absolutizeConfigPaths({ db: "mirror/siren.db", dir: "music" }, HOME)).toEqual({
      db: join(HOME, "mirror", "siren.db"),
      dir: join(HOME, "music"),
    });
  });

  it("keeps absolute db and dir unchanged", () => {
    expect(absolutizeConfigPaths({ db: "/data/siren.db", dir: "/music" }, HOME)).toEqual({
      db: "/data/siren.db",
      dir: "/music",
    });
  });

  it("expands ~/ in db and dir against the injected home", () => {
    expect(absolutizeConfigPaths({ db: "~/db/siren.db", dir: "~/music" }, HOME)).toEqual({
      db: join(HOME, "db", "siren.db"),
      dir: join(HOME, "music"),
    });
  });

  it("leaves ffmpeg (a binary path, not home-anchored) untouched", () => {
    expect(absolutizeConfigPaths({ ffmpeg: "bin/ffmpeg", dir: "music" }, HOME)).toEqual({
      ffmpeg: "bin/ffmpeg",
      dir: join(HOME, "music"),
    });
  });

  it("passes an empty config through", () => {
    expect(absolutizeConfigPaths({}, HOME)).toEqual({});
  });
});
