import { progress as clackProgress } from "@clack/prompts";
import type { Writable } from "node:stream";
import type { Progress, TerminalCaps } from "./index.js";
import type { LiveContext } from "./spinner.js";

// clack progress 是增量式 advance(step),用大步进粒度把绝对 fraction 换算成 delta。
const PROGRESS_STEPS = 1000;

/**
 * progress 封装:交互终端用 clack progress 条(clack 1.7,输出走 err);
 * 非交互时 update 为 no-op,done/fail 落 err 静态行。fraction 截断到 [0,1]。
 */
export function createProgress(label: string, { caps, err, theme, symbols }: LiveContext): Progress {
  let current = 0;
  let text = label;
  const clamp = (fraction: number): number => Math.min(1, Math.max(0, fraction));

  if (!caps.interactive) {
    return {
      update(fraction, nextLabel) {
        current = clamp(fraction); // 记录但不输出:no-op 语义
        if (nextLabel !== undefined) text = nextLabel;
      },
      done(message) {
        err.write(`${theme.success(symbols.success)} ${message ?? text}\n`);
      },
      fail(message) {
        err.write(`${theme.error(symbols.error)} ${message}\n`);
      },
    };
  }

  // clack 类型要求 node:stream Writable,与 NodeJS.WritableStream 结构兼容但无法被推断统一
  const output = err as unknown as Writable;
  const inner = clackProgress({ output, max: PROGRESS_STEPS });
  inner.start(label);

  return {
    update(fraction, nextLabel) {
      const next = clamp(fraction);
      const delta = Math.max(0, Math.round((next - current) * PROGRESS_STEPS));
      current = next;
      if (nextLabel !== undefined) text = nextLabel;
      inner.advance(delta, text);
    },
    done(message) {
      inner.clear();
      err.write(`${theme.success(symbols.success)} ${message ?? text}\n`);
    },
    fail(message) {
      inner.clear();
      err.write(`${theme.error(symbols.error)} ${message}\n`);
    },
  };
}
