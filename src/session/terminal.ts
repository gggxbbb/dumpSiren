/**
 * 会话终端状态管理:进入/退出全屏交互模式,并保证进程退出(含 Ctrl-C)时
 * 干净还原终端(显示光标 / 退出 alternate screen / 复位 raw mode)。
 *
 * terminal-kit 是唯一终端抽象层:所有输出经 `term`,禁止混用 console.log
 * / process.stdout.write。
 */
import terminalKit from "terminal-kit";
import type { Terminal } from "terminal-kit";
import { STRINGS } from "./strings.js";

/** 单例 terminal 实例(可调用:`term("文本")` 直接输出,返回自身)。 */
export const term: Terminal = terminalKit.terminal;

/** stdin 与 stdout 均为交互式 TTY 时,会话才可用。 */
export function isTTY(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/** 非 TTY 环境下调用 enterSession() 时抛出。 */
export class NotTTYError extends Error {}

let entered = false;
const cleanupCallbacks: Array<() => void> = [];
let exitHandlersInstalled = false;

/**
 * 进入会话:切换到 alternate screen(全屏)并隐藏光标。
 * 幂等;非 TTY 时抛出 NotTTYError(退出码 1 由调用方负责)。
 */
export function enterSession(): void {
  if (!isTTY()) {
    throw new NotTTYError(STRINGS.error.needTTY);
  }
  if (entered) return;
  entered = true;
  term.fullscreen(true);
  term.hideCursor();
  term.clear();
  installExitHandlers();
}

/**
 * 退出会话:先跑注册的清理回调,再还原终端(显示光标 / 退出 alternate
 * screen / 复位 raw mode / 样式复位)。幂等,未进入会话时为 no-op。
 */
export function exitSession(): void {
  if (!entered) return;
  runCleanups();
  restoreTerminal();
  entered = false;
}

/**
 * 注册退出清理回调:显式 exitSession()、进程 exit、SIGINT(Ctrl-C)时都会
 * 执行,按注册顺序,后注册的先执行(栈序)。回调应同步且不抛错;抛错被吞,
 * 不阻断终端还原。
 */
export function onExitCleanup(cb: () => void): void {
  cleanupCallbacks.push(cb);
}

function runCleanups(): void {
  while (cleanupCallbacks.length > 0) {
    const cb = cleanupCallbacks.pop();
    try {
      cb?.();
    } catch {
      // 清理回调失败不得阻断终端还原
    }
  }
}

/** 还原终端:光标可见、退出 alternate screen、raw mode 关闭、样式复位。 */
function restoreTerminal(): void {
  term.grabInput(false);
  term.hideCursor(false);
  term.fullscreen(false);
  term.styleReset();
}

/**
 * 兜底退出路径:进程级 SIGINT / exit。会话视图里 Ctrl-C 由 terminal-kit
 * grabInput 作为按键事件处理(走 exitSession),这里覆盖 grabInput 未启用
 * 或事件被吞的边角,保证任何情况下终端都被还原。
 */
function installExitHandlers(): void {
  if (exitHandlersInstalled) return;
  exitHandlersInstalled = true;

  process.on("SIGINT", () => {
    if (!entered) return;
    runCleanups();
    restoreTerminal();
    process.exit(130);
  });

  process.on("exit", () => {
    if (!entered) return;
    restoreTerminal();
  });
}
