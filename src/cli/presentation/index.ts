import { createProgress } from "./progress.js";
import { confirmPrompt } from "./prompt.js";
import { createSpinner } from "./spinner.js";
import { symbolsFor } from "./symbols.js";
import { renderTable } from "./table.js";
import { createTheme } from "./theme.js";

export interface TerminalCaps { interactive: boolean; prompts: boolean; color: boolean; unicode: boolean }
export interface UIOptions { out: NodeJS.WritableStream; err: NodeJS.WritableStream; caps: TerminalCaps }
export type ConfirmResult = "yes" | "no" | "cancel";
export interface TableColumn { header: string; align?: "left" | "right"; minWidth?: number }
export interface Spinner {
  update(label: string): void;   // 非交互:no-op
  stop(message?: string): void;  // err 上最终 ✓ 行
  fail(message: string): void;   // err 上最终 ✗ 行
}
export interface Progress {
  update(fraction: number, label?: string): void; // fraction ∈ [0,1];非交互:no-op
  done(message?: string): void;
  fail(message: string): void;
}
export interface UI {
  readonly caps: TerminalCaps;
  result(text: string): void;                          // 纯结果 → out,无装饰
  section(title: string, hint?: string): void;         // ◆ Search  ·  "Wish"
  info(message: string): void;                         // · muted
  muted(message: string): void;                        // dim 行,无符号
  success(message: string): void;                      // ✓
  warning(message: string): void;                      // !
  error(message: string, detail?: string): void;       // ✗ + 缩进 detail
  cancelled(message: string): void;                    // ○
  table(columns: TableColumn[], rows: string[][], opts?: { target?: "out" | "err" }): void; // 默认 err
  confirm(message: string, opts?: { initial?: boolean }): Promise<ConfirmResult>; // 需 caps.prompts,否则 throw
  spinner(label: string): Spinner;
  progress(label: string): Progress;
}

export function createUI(opts: UIOptions): UI;
export function createUI({ out, err, caps }: UIOptions): UI {
  const theme = createTheme(caps.color);
  const symbols = symbolsFor(caps.unicode);
  const writeErr = (line: string): void => {
    err.write(`${line}\n`);
  };
  const terminalWidth = (stream: NodeJS.WritableStream): number => {
    if ("columns" in stream) {
      const columns = stream.columns;
      if (typeof columns === "number" && columns > 0) return columns;
    }
    return 80;
  };

  return {
    caps,
    result(text) {
      out.write(`${text}\n`);
    },
    section(title, hint) {
      const head = `${theme.accent(symbols.section)} ${theme.heading(title)}`;
      writeErr(hint === undefined ? head : `${head}${theme.muted(`  ·  ${hint}`)}`);
    },
    info(message) {
      writeErr(theme.muted(`${symbols.info} ${message}`));
    },
    muted(message) {
      writeErr(theme.muted(message));
    },
    success(message) {
      writeErr(`${theme.success(symbols.success)} ${message}`);
    },
    warning(message) {
      writeErr(`${theme.warning(symbols.warning)} ${message}`);
    },
    error(message, detail) {
      writeErr(`${theme.error(symbols.error)} ${message}`);
      if (detail !== undefined) {
        for (const line of detail.split("\n")) writeErr(theme.muted(`    ${line}`));
      }
    },
    cancelled(message) {
      writeErr(`${theme.muted(symbols.cancelled)} ${message}`);
    },
    table(columns, rows, tableOpts) {
      const target = tableOpts?.target === "out" ? out : err;
      // stdout 上的结果表永远无 ANSI,stderr 上的装饰表跟随 caps.color
      const tableTheme = target === out ? createTheme(false) : theme;
      const text = renderTable(columns, rows, { width: terminalWidth(target), theme: tableTheme });
      if (text.length > 0) target.write(`${text}\n`);
    },
    async confirm(message, confirmOpts) {
      if (!caps.prompts) {
        throw new Error("cannot prompt: stdin is not an interactive terminal");
      }
      return confirmPrompt(message, { initial: confirmOpts?.initial ?? true, err });
    },
    spinner(label) {
      return createSpinner(label, { caps, err, theme, symbols });
    },
    progress(label) {
      return createProgress(label, { caps, err, theme, symbols });
    },
  };
}

export { detectCaps } from "./terminal.js";
export type { CapStreams } from "./terminal.js";
export type { Theme } from "./theme.js";
export type { Symbols } from "./symbols.js";
