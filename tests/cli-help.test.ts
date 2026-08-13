import { Command, CommanderError } from "commander";
import { describe, expect, it } from "vitest";
import { installHelp } from "../src/cli/help.js";
import { createUI, type TerminalCaps } from "../src/cli/presentation/index.js";
import { displayWidth } from "../src/cli/presentation/table.js";
import { MemoryStream } from "./presentation/helpers.js";

const plainCaps: TerminalCaps = { interactive: false, prompts: false, color: false, unicode: true };
const colorCaps: TerminalCaps = { interactive: true, prompts: false, color: true, unicode: true };
const asciiCaps: TerminalCaps = { interactive: false, prompts: false, color: false, unicode: false };

/** 与 cli.ts 相同的命令注册表(name/description/version/命令/参数/option)。 */
const buildProgram = (): Command => {
  const program = new Command();
  program
    .name("dumpsiren")
    .description(
      "Mirror Monster Siren music metadata locally, search it, and download audio on demand",
    )
    .version("0.1.0")
    .option("--db <path>", "override the database location");

  program
    .command("sync")
    .alias("s")
    .description("fully refresh the local metadata mirror from SIREN")
    .action(() => {});

  program
    .command("search")
    .alias("se")
    .description("search Songs by name, artists, or Album name")
    .argument("<query>", "search text")
    .option("--json", "emit machine-readable JSON")
    .option("--limit <n>", "cap the number of results", "20")
    .action(() => {});

  program
    .command("download")
    .alias("dl")
    .description("download Songs by CID, glob, or fuzzy name (apt-style)")
    .argument("[target...]", "one or more Targets (omit with --all)")
    .option("-y, --yes", "skip the plan confirmation")
    .option("--all", "download every Song not yet on disk (omit targets)")
    .option("--dir <path>", "library directory (default: ./siren-library, or config dir)")
    .action(() => {});

  program
    .command("status")
    .alias("st")
    .description("show download progress and disk usage vs the mirror")
    .option("--dir <path>", "library directory (default: ./siren-library, or config dir)")
    .action(() => {});

  program
    .command("verify")
    .alias("v")
    .description("check downloaded files against their recorded sizes")
    .option("--dir <path>", "library directory (default: ./siren-library, or config dir)")
    .action(() => {});

  program
    .command("dump")
    .alias("d")
    .description("export the flat library view")
    .requiredOption("--format <fmt>", "json | csv | xml")
    .action(() => {});

  program
    .command("serve")
    .alias("sv")
    .description("start the embedded web console")
    .option("--port <n>", "listen port", "7878")
    .option("--host <addr>", "listen address", "127.0.0.1")
    .option("--dir <path>", "library directory (default: ./siren-library, or config dir)")
    .option("--open", "open the console in the default browser after startup")
    .action(() => {});

  program
    .command("config")
    .alias("c")
    .description("persist default values (db / dir / ffmpeg) in the user config file")
    .argument("<action>", "get | set | unset")
    .argument("[key]", "config key — db | dir | ffmpeg")
    .argument("[value]", "new value (set only)")
    .action(() => {});

  return program;
};

const setup = (caps: TerminalCaps) => {
  const out = new MemoryStream();
  const err = new MemoryStream();
  const ui = createUI({ out, err, caps });
  const program = buildProgram();
  installHelp(program, ui);
  return { out, err, ui, program };
};

const subcommand = (program: Command, name: string): Command => {
  const cmd = program.commands.find((c) => c.name() === name);
  if (cmd === undefined) throw new Error(`subcommand ${name} not registered`);
  return cmd;
};

describe("installHelp — 顶层 help", () => {
  it("renders header, intro, and the five blocks USAGE/COMMANDS/OPTIONS/EXAMPLES", () => {
    const { program } = setup(plainCaps);
    const help = program.helpInformation();

    expect(help).toContain("◆ dumpsiren");
    expect(help).toContain("Mirror Monster Siren music metadata locally");
    expect(help).toContain("USAGE");
    expect(help).toContain("$ dumpsiren <command> [options]");
    expect(help).toContain("COMMANDS");
    expect(help).toContain("OPTIONS");
    expect(help).toContain("EXAMPLES");
  });

  it("lists every registered command with its registry description, name column aligned", () => {
    const { program } = setup(plainCaps);
    const help = program.helpInformation();
    const lines = help.split("\n");

    const expected: Array<[string, string]> = [
      ["sync|s", "fully refresh the local metadata mirror from SIREN"],
      ["search|se", "search Songs by name, artists, or Album name"],
      ["download|dl", "download Songs by CID, glob, or fuzzy name (apt-style)"],
      ["status|st", "show download progress and disk usage vs the mirror"],
      ["verify|v", "check downloaded files against their recorded sizes"],
      ["dump|d", "export the flat library view"],
      ["serve|sv", "start the embedded web console"],
      ["config|c", "persist default values (db / dir / ffmpeg) in the user config file"],
    ];
    // Long descriptions wrap under the (now wider, alias-bearing) term column;
    // the full text is still present once lines are re-joined.
    const joined = lines.join(" ").replace(/\s+/g, " ");
    const descColumns: number[] = [];
    for (const [name, description] of expected) {
      const row = lines.find((line) => line.startsWith(`  ${name} `));
      expect(row, `row for ${name}`).toBeDefined();
      expect(joined).toContain(description);
      // description column = position of its first two words (unique per row,
      // never present in the term part)
      const firstWords = description.split(" ").slice(0, 2).join(" ");
      descColumns.push((row as string).indexOf(firstWords));
    }
    // 名称列对齐:所有描述起始于同一列
    expect(new Set(descColumns).size).toBe(1);
  });

  it("renders OPTIONS from the registry including the built-in help option", () => {
    const { program } = setup(plainCaps);
    const help = program.helpInformation();

    expect(help).toContain("--db <path>");
    expect(help).toContain("override the database location");
    expect(help).toContain("-h, --help");
    expect(help).toContain("-V, --version");
  });

  it("renders the four EXAMPLES lines", () => {
    const { program } = setup(plainCaps);
    const help = program.helpInformation();

    expect(help).toContain("  $ dumpsiren sync\n");
    expect(help).toContain('  $ dumpsiren search "Little Wish"\n');
    expect(help).toContain("  $ dumpsiren download 953953\n");
    expect(help).toContain('  $ dumpsiren download "Little Wish"\n');
  });

  it("reflects the live registry instead of hardcoding the command set", () => {
    const out = new MemoryStream();
    const err = new MemoryStream();
    const ui = createUI({ out, err, caps: plainCaps });
    const program = new Command();
    program.name("probe").description("probe cli").version("9.9.9");
    program.command("frobnicate").description("does nothing").action(() => {});
    installHelp(program, ui);

    const help = program.helpInformation();
    expect(help).toContain("◆ probe");
    expect(help).toContain("frobnicate");
    expect(help).toContain("does nothing");
    // COMMANDS 块不出现 sync 行(EXAMPLES 是固定示例,不算注册表内容)
    expect(help).not.toMatch(/^ {2}sync /m);
    expect(help).toContain("$ probe <command> [options]");
    expect(help).toContain("$ probe sync");
  });
});

describe("installHelp — 子命令 --help", () => {
  it("renders usage/arguments/options/description with the same style", () => {
    const { program } = setup(plainCaps);
    const help = subcommand(program, "search").helpInformation();

    expect(help).toContain("◆ dumpsiren search");
    expect(help).toContain("search Songs by name, artists, or Album name");
    expect(help).toContain("$ dumpsiren search <query> [options]");
    expect(help).toContain("ARGUMENTS");
    expect(help).toContain("<query>");
    expect(help).toContain("search text");
    expect(help).toContain("--json");
    expect(help).toContain("emit machine-readable JSON");
    expect(help).toContain("--limit <n>");
    expect(help).toContain('default: "20"');
    expect(help).not.toContain("COMMANDS");
  });

  it("shows ancestor options as GLOBAL OPTIONS", () => {
    const { program } = setup(plainCaps);
    const help = subcommand(program, "search").helpInformation();

    expect(help).toContain("GLOBAL OPTIONS");
    expect(help).toContain("--db <path>");
  });

  it("renders variadic arguments in usage and ARGUMENTS", () => {
    const { program } = setup(plainCaps);
    const help = subcommand(program, "download").helpInformation();

    expect(help).toContain("$ dumpsiren download [target...] [options]");
    expect(help).toContain("[target...]");
    expect(help).toContain("one or more Targets (omit with --all)");
    expect(help).toContain("-y, --yes");
  });

  it("drives `dumpsiren search --help` through the new renderer", () => {
    const { program } = setup(plainCaps);
    const helpOut = new MemoryStream();
    program.configureOutput({ writeOut: (str) => void helpOut.write(str) });
    // exitOverride 在子命令创建后调用时不会传播,逐命令设置
    program.exitOverride();
    for (const cmd of program.commands) cmd.exitOverride();

    let caught: unknown;
    try {
      program.parse(["node", "dumpsiren", "search", "--help"]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CommanderError);
    expect((caught as CommanderError).code).toBe("commander.helpDisplayed");
    expect(helpOut.text).toContain("◆ dumpsiren search");
    expect(helpOut.text).toContain("$ dumpsiren search <query> [options]");
  });
});

describe("installHelp — version", () => {
  it("prints 'dumpsiren <version>' to stdout and exits 0", () => {
    const { out, program } = setup(plainCaps);
    program.exitOverride();

    let caught: unknown;
    try {
      program.parse(["node", "dumpsiren", "--version"]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CommanderError);
    expect((caught as CommanderError).code).toBe("commander.version");
    expect((caught as CommanderError).exitCode).toBe(0);
    expect(out.text).toBe("dumpsiren 0.1.0\n");
  });
});

describe("installHelp — caps matrix", () => {
  it("emits zero ANSI in non-TTY caps and stays plain-text readable", () => {
    const { program } = setup(plainCaps);
    const help = program.helpInformation();
    const subHelp = subcommand(program, "search").helpInformation();

    expect(help).not.toContain("\x1b[");
    expect(subHelp).not.toContain("\x1b[");
    // 纯文本可读:关键块标题裸文本存在
    expect(help).toMatch(/^USAGE$/m);
    expect(help).toMatch(/^COMMANDS$/m);
  });

  it("emits ANSI when caps.color is on", () => {
    const { program } = setup(colorCaps);
    expect(program.helpInformation()).toContain("\x1b[");
  });

  it("falls back to ASCII symbols when caps.unicode is off", () => {
    const { program } = setup(asciiCaps);
    const help = program.helpInformation();

    expect(help).toContain("* dumpsiren");
    expect(help).not.toContain("◆");
  });

  it("never exceeds 80 columns at the default width", () => {
    const { program } = setup(plainCaps);
    const texts = [program.helpInformation(), ...program.commands.map((c) => c.helpInformation())];
    for (const text of texts) {
      for (const line of text.split("\n")) {
        expect(displayWidth(line)).toBeLessThanOrEqual(80);
      }
    }
  });

  it("shrinks layout within a narrower terminal width", () => {
    const { program } = setup(plainCaps);
    program.configureOutput({ getOutHelpWidth: () => 50, getErrHelpWidth: () => 50 });
    const help = subcommand(program, "download").helpInformation();

    const lines = help.split("\n").filter((line) => line.length > 0);
    for (const line of lines) {
      expect(displayWidth(line)).toBeLessThanOrEqual(50);
    }
    // 内容未丢失:长描述被换行而不是截断(对齐空白先归一化)
    const joined = lines.join(" ").replace(/\s+/g, " ");
    expect(joined).toContain("download Songs by CID, glob, or fuzzy name (apt-style)");
    expect(joined).toContain("one or more Targets");
  });
});
