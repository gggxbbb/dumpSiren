import { spinner as clackSpinner } from "@clack/prompts";
import type { Writable } from "node:stream";
import type { Spinner, TerminalCaps } from "./index.js";
import type { Symbols } from "./symbols.js";
import type { Theme } from "./theme.js";

export interface LiveContext {
  caps: TerminalCaps;
  err: NodeJS.WritableStream;
  theme: Theme;
  symbols: Symbols;
}

/**
 * spinner 封装:交互终端用 clack 动画(输出走 err,clack 1.7 SpinnerOptions.output,
 * dist/index.d.mts:848→36);非交互时 update 为 no-op,stop/fail 落 err 静态行。
 * 终态行由本层 theme/symbols 渲染(clack 自带的 ◇/x 符号不符合本层符号体系),
 * 先 clear() 清掉动画帧再写终态行。
 */
export function createSpinner(label: string, { caps, err, theme, symbols }: LiveContext): Spinner {
  let current = label;
  const finalLine = (symbol: string, color: (s: string) => string, message: string): void => {
    err.write(`${color(symbol)} ${message}\n`);
  };

  if (!caps.interactive) {
    return {
      update(next) {
        current = next; // 记录但不输出:no-op 语义
      },
      stop(message) {
        finalLine(symbols.success, theme.success, message ?? current);
      },
      fail(message) {
        finalLine(symbols.error, theme.error, message);
      },
    };
  }

  // clack 类型要求 node:stream Writable,与 NodeJS.WritableStream 结构兼容但无法被推断统一
  const output = err as unknown as Writable;
  const inner = clackSpinner({ output });
  inner.start(label);

  return {
    update(next) {
      current = next;
      inner.message(next);
    },
    stop(message) {
      inner.clear();
      finalLine(symbols.success, theme.success, message ?? current);
    },
    fail(message) {
      inner.clear();
      finalLine(symbols.error, theme.error, message);
    },
  };
}
