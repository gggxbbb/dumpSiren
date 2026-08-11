import { describe, expect, it } from "vitest";
import { detectCaps } from "../../src/cli/presentation/index.js";

const tty = { isTTY: true };
const notTty = { isTTY: false };
const allTty = { in: tty, out: tty, err: tty };

describe("detectCaps", () => {
  it("interactive requires out&&err TTY and no CI", () => {
    expect(detectCaps({}, allTty).interactive).toBe(true);
    expect(detectCaps({}, { in: tty, out: tty, err: notTty }).interactive).toBe(false);
    expect(detectCaps({}, { in: tty, out: notTty, err: tty }).interactive).toBe(false);
    expect(detectCaps({ CI: "true" }, allTty).interactive).toBe(false);
    expect(detectCaps({ CI: "1" }, allTty).interactive).toBe(false);
  });

  it("prompts additionally requires stdin TTY", () => {
    expect(detectCaps({}, allTty).prompts).toBe(true);
    expect(detectCaps({}, { in: notTty, out: tty, err: tty }).prompts).toBe(false);
    expect(detectCaps({}, { in: tty, out: notTty, err: notTty }).prompts).toBe(false);
  });

  it("color: FORCE_COLOR wins, then NO_COLOR, then TERM=dumb, else out TTY", () => {
    expect(detectCaps({ FORCE_COLOR: "1" }, { in: notTty, out: notTty, err: notTty }).color).toBe(true);
    expect(detectCaps({ FORCE_COLOR: "0" }, allTty).color).toBe(false);
    expect(detectCaps({ FORCE_COLOR: "1", NO_COLOR: "1" }, allTty).color).toBe(true);
    expect(detectCaps({ NO_COLOR: "1" }, allTty).color).toBe(false);
    expect(detectCaps({ TERM: "dumb" }, allTty).color).toBe(false);
    expect(detectCaps({}, allTty).color).toBe(true);
    expect(detectCaps({}, { in: notTty, out: notTty, err: notTty }).color).toBe(false);
  });

  it("unicode: TERM=linux on posix; on win32 needs a modern-terminal signal", () => {
    expect(detectCaps({ TERM: "linux" }, allTty, "linux").unicode).toBe(false);
    expect(detectCaps({ TERM: "xterm-256color" }, allTty, "darwin").unicode).toBe(true);
    expect(detectCaps({}, allTty, "win32").unicode).toBe(false);
    expect(detectCaps({ WT_SESSION: "abc" }, allTty, "win32").unicode).toBe(true);
    expect(detectCaps({ TERM_PROGRAM: "vscode" }, allTty, "win32").unicode).toBe(true);
  });
});
