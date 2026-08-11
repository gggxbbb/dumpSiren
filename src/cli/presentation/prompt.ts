import { confirm as clackConfirm, isCancel as clackIsCancel } from "@clack/prompts";
import type { Writable } from "node:stream";
import type { ConfirmResult } from "./index.js";

/** clack 注入点:测试可替换,生产默认真实 clack。 */
export interface ConfirmDeps {
  ask(message: string, initial: boolean, err: NodeJS.WritableStream): Promise<boolean | symbol>;
  isCancel(value: unknown): boolean;
}

const clackDeps: ConfirmDeps = {
  ask: (message, initial, err) => {
    // clack 类型要求 node:stream Writable,与 NodeJS.WritableStream 结构兼容但无法被推断统一
    const output = err as unknown as Writable;
    // clack 1.7: confirm(opts): Promise<boolean | symbol>(dist/index.d.mts:330);
    // output 走 CommonOptions.output(dist/index.d.mts:38),装饰落 err。
    return clackConfirm({
      message,
      initialValue: initial,
      active: "Yes",
      inactive: "No",
      output,
    });
  },
  isCancel: clackIsCancel,
};

/** Ctrl+C(cancel symbol)→ "cancel",不抛异常。 */
export function mapConfirmResult(value: boolean | symbol, isCancel: (v: unknown) => boolean): ConfirmResult {
  if (isCancel(value)) return "cancel";
  return value === true ? "yes" : "no";
}

export async function confirmPrompt(
  message: string,
  opts: { initial: boolean; err: NodeJS.WritableStream },
  deps: ConfirmDeps = clackDeps,
): Promise<ConfirmResult> {
  const value = await deps.ask(message, opts.initial, opts.err);
  return mapConfirmResult(value, deps.isCancel);
}
