import type { Argument, Command, Option } from "commander";
import type { UI } from "./presentation/index.js";
import { displayWidth } from "./presentation/table.js";
import { symbolsFor, type Symbols } from "./presentation/symbols.js";
import { createTheme, type Theme } from "./presentation/theme.js";

/**
 * 自定义 help/version renderer。数据全部取自 commander 活注册表
 * (name/description/commands/options/registeredArguments),不双份维护;
 * 样式取自 presentation layer 的 theme/symbols,与 ui caps 同源。
 *
 * 装配方在注册完全部命令与 version 之后调用一次 installHelp。
 */

const INDENT = "  ";
const COLUMN_GAP = 2;
const MIN_DESC_WIDTH = 24;
/** 窄于此宽度不做换行( commander 同款底线 )。 */
const MIN_WRAP_WIDTH = 20;
/** 顶部简介最多两行。 */
const MAX_INTRO_LINES = 2;

interface Style {
  theme: Theme;
  symbols: Symbols;
  width: number;
}

/** commander 运行时存在但 typings 未公开的内部成员。 */
interface CommandInternals {
  _getHelpOption(): Option | null;
  _hidden?: boolean;
  _exit(exitCode: number, code: string, message: string): void;
  removeAllListeners(event: string | symbol): unknown;
}

const internals = (cmd: Command): CommandInternals => cmd as unknown as CommandInternals;

/** `<query>` / `[foo]` / `<target...>` —— commander humanReadableArgName 同款。 */
const humanArgName = (arg: Argument): string => {
  const name = arg.variadic ? `${arg.name()}...` : arg.name();
  return arg.required ? `<${name}>` : `[${name}]`;
};

const extrasSuffix = (
  argChoices: readonly string[] | undefined,
  defaultValue: unknown,
  defaultValueDescription: string | undefined,
): string => {
  const extras: string[] = [];
  if (argChoices !== undefined) {
    extras.push(`choices: ${argChoices.map((c) => JSON.stringify(c)).join(", ")}`);
  }
  if (defaultValue !== undefined) {
    extras.push(`default: ${defaultValueDescription ?? JSON.stringify(defaultValue)}`);
  }
  return extras.length > 0 ? ` (${extras.join("; ")})` : "";
};

/** commander optionDescription 同款:description + (choices/default)。 */
const optionDescription = (option: Option): string => {
  const showDefault =
    option.required || option.optional || (option.isBoolean() && typeof option.defaultValue === "boolean");
  const suffix = showDefault
    ? extrasSuffix(option.argChoices, option.defaultValue, option.defaultValueDescription)
    : extrasSuffix(option.argChoices, undefined, undefined);
  return `${option.description}${suffix}`;
};

const argumentDescription = (arg: Argument): string =>
  `${arg.description}${extrasSuffix(arg.argChoices, arg.defaultValue, arg.defaultValueDescription)}`;

/** command 自身的可见 option + 内建 help option。 */
const visibleOptions = (cmd: Command): Option[] => {
  const options = cmd.options.filter((o) => !o.hidden);
  const helpOption = internals(cmd)._getHelpOption();
  if (
    helpOption !== null
    && !helpOption.hidden
    && !options.some((o) => o.short === helpOption.short || o.long === helpOption.long)
  ) {
    options.push(helpOption);
  }
  return options;
};

/** 祖先链上的 option(不含 help option),供子命令 GLOBAL OPTIONS 块。 */
const visibleGlobalOptions = (cmd: Command): Option[] => {
  const globals: Option[] = [];
  for (let ancestor = cmd.parent; ancestor !== null; ancestor = ancestor.parent) {
    globals.unshift(...ancestor.options.filter((o) => !o.hidden));
  }
  return globals;
};

const visibleCommands = (cmd: Command): Command[] =>
  cmd.commands.filter((sub) => internals(sub)._hidden !== true);

const commandPath = (cmd: Command): string => {
  const names: string[] = [];
  for (let current: Command | null = cmd; current !== null; current = current.parent) {
    names.unshift(current.name());
  }
  return names.join(" ");
};

/** 纯文本按词换行;单个超长词不硬拆。text 不得含 ANSI。 */
const wrapText = (text: string, width: number): string[] => {
  if (width < MIN_WRAP_WIDTH) return [text];
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  const first = words[0];
  if (first === undefined) return [""];
  const lines: string[] = [];
  let current = first;
  for (const word of words.slice(1)) {
    if (displayWidth(current) + 1 + displayWidth(word) <= width) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  lines.push(current);
  return lines;
};

interface HelpRow {
  /** 纯文本 term,用于列宽与对齐计算。 */
  term: string;
  /** 已着色的 term(accent 名称 + muted 参数),显示宽度必须与 term 一致。 */
  styled: string;
  description: string;
}

/** 渲染 term/desc 两列行;term 列按最宽项对齐,desc 超宽时换行并悬挂缩进到 desc 列。 */
const renderRows = (rows: HelpRow[], { theme, width }: Style): string[] => {
  const termWidth = rows.reduce((max, row) => Math.max(max, displayWidth(row.term)), 0);
  const descColumn = INDENT.length + termWidth + COLUMN_GAP;
  const lines: string[] = [];
  for (const row of rows) {
    const pad = " ".repeat(termWidth - displayWidth(row.term));
    const head = `${INDENT}${row.styled}${pad}`;
    if (row.description.length === 0) {
      lines.push(head.trimEnd());
      continue;
    }
    const descWidth = width - descColumn;
    if (descWidth < MIN_DESC_WIDTH) {
      // 过窄:描述整体下沉一行,保持可读。
      lines.push(head.trimEnd());
      for (const piece of wrapText(row.description, width - INDENT.length * 2)) {
        lines.push(`${INDENT}${INDENT}${theme.muted(piece)}`);
      }
      continue;
    }
    const wrapped = wrapText(row.description, descWidth);
    lines.push(`${head}${" ".repeat(COLUMN_GAP)}${theme.muted(wrapped[0] ?? "")}`);
    for (const piece of wrapped.slice(1)) {
      lines.push(`${" ".repeat(descColumn)}${theme.muted(piece)}`);
    }
  }
  return lines;
};

const renderSection = (title: string, rows: HelpRow[], style: Style): string[] =>
  rows.length === 0 ? [] : ["", style.theme.heading(title), ...renderRows(rows, style)];

const renderHelp = (cmd: Command, program: Command, style: Style): string => {
  const { theme, symbols } = style;
  const path = commandPath(cmd);
  const lines: string[] = [];

  // ◆ dumpsiren[ sub] + 简介(muted,最多两行)
  lines.push(`${theme.accent(symbols.section)} ${theme.heading(path)}`);
  const description = cmd.description();
  if (description.length > 0) {
    const wrapped = wrapText(description, style.width - INDENT.length);
    const shown = wrapped.slice(0, MAX_INTRO_LINES);
    const last = shown[shown.length - 1];
    if (wrapped.length > MAX_INTRO_LINES && last !== undefined) {
      shown[shown.length - 1] = `${last} …`;
    }
    for (const line of shown) lines.push(`${INDENT}${theme.muted(line)}`);
  }

  // USAGE —— 顶层固定 `<command> [options]`,子命令跟随注册表参数
  const usageParts: string[] = [];
  if (cmd === program && visibleCommands(cmd).length > 0) usageParts.push("<command>");
  usageParts.push(...cmd.registeredArguments.map(humanArgName));
  if (visibleOptions(cmd).length > 0) usageParts.push("[options]");
  lines.push("", theme.heading("USAGE"));
  lines.push(`${INDENT}$ ${path}${usageParts.length > 0 ? ` ${usageParts.join(" ")}` : ""}`);

  // ARGUMENTS(子命令)
  lines.push(
    ...renderSection(
      "ARGUMENTS",
      cmd.registeredArguments.map((arg) => {
        const term = humanArgName(arg);
        return { term, styled: theme.accent(term), description: argumentDescription(arg) };
      }),
      style,
    ),
  );

  // OPTIONS
  lines.push(
    ...renderSection(
      "OPTIONS",
      visibleOptions(cmd).map((option) => ({
        term: option.flags,
        styled: theme.accent(option.flags),
        description: optionDescription(option),
      })),
      style,
    ),
  );

  // GLOBAL OPTIONS(子命令:祖先链 option,如 --db)
  if (cmd.parent !== null) {
    lines.push(
      ...renderSection(
        "GLOBAL OPTIONS",
        visibleGlobalOptions(cmd).map((option) => ({
          term: option.flags,
          styled: theme.accent(option.flags),
          description: optionDescription(option),
        })),
        style,
      ),
    );
  }

  // COMMANDS —— 命令名 accent、参数 muted、描述 muted、名称列对齐
  lines.push(
    ...renderSection(
      "COMMANDS",
      visibleCommands(cmd).map((sub) => {
        const namePart = [sub.name(), ...sub.aliases()].join("|");
        const argTerms = sub.registeredArguments.map(humanArgName).join(" ");
        const term = argTerms.length > 0 ? `${namePart} ${argTerms}` : namePart;
        const styled = `${theme.accent(namePart)}${argTerms.length > 0 ? theme.muted(` ${argTerms}`) : ""}`;
        return { term, styled, description: sub.summary() || sub.description() };
      }),
      style,
    ),
  );

  // EXAMPLES(仅顶层)
  if (cmd === program) {
    const name = program.name();
    const examples = [
      `$ ${name} sync`,
      `$ ${name} search "Little Wish"`,
      `$ ${name} download 953953`,
      `$ ${name} download "Little Wish"`,
    ];
    lines.push("", theme.heading("EXAMPLES"));
    for (const example of examples) lines.push(`${INDENT}${theme.muted(example)}`);
  }

  return `${lines.join("\n")}\n`;
};

/**
 * 把所有命令(含全部子命令)的 help 渲染挂钩到新 renderer,并把 version
 * 输出改为 `<name> <version>`。在注册完全部命令与 .version() 之后调用。
 */
export function installHelp(program: Command, ui: UI): void {
  const theme = createTheme(ui.caps.color);
  const symbols = symbolsFor(ui.caps.unicode);

  // help 输出的 ANSI 剥离跟随 ui.caps.color,而不是 commander 默认的 process.stdout 探测。
  program.configureOutput({
    getOutHasColors: () => ui.caps.color,
    getErrHasColors: () => ui.caps.color,
  });

  const installRenderer = (cmd: Command): void => {
    cmd.configureHelp({
      formatHelp: (target, helper) =>
        renderHelp(target, program, { theme, symbols, width: helper.helpWidth ?? 80 }),
    });
    for (const sub of cmd.commands) installRenderer(sub);
  };
  installRenderer(program);

  // version:替换 commander 注册的 option:version 监听器,输出经 ui.result(stdout 纯净)。
  const version = program.version();
  if (version !== undefined) {
    const programInternals = program as unknown as CommandInternals;
    const versionOption = program.options.find((o) => o.long === "--version");
    const event = `option:${versionOption?.name() ?? "version"}`;
    programInternals.removeAllListeners(event);
    program.on(event, () => {
      ui.result(`${program.name()} ${version}`);
      // commander 内部的退出路径,尊重 exitOverride(测试可拦截)。
      programInternals._exit(0, "commander.version", version);
    });
  }
}
