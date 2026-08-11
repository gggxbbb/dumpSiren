import { describe, expect, it } from "vitest";
import { confirmPrompt, mapConfirmResult, type ConfirmDeps } from "../../src/cli/presentation/prompt.js";
import { MemoryStream } from "./helpers.js";

const notCancel = (_v: unknown): boolean => false;

describe("mapConfirmResult", () => {
  it("maps true/false to yes/no", () => {
    expect(mapConfirmResult(true, notCancel)).toBe("yes");
    expect(mapConfirmResult(false, notCancel)).toBe("no");
  });

  it("maps the clack cancel symbol to cancel without throwing", () => {
    const cancelSymbol = Symbol("clack:cancel");
    expect(mapConfirmResult(cancelSymbol, (v) => v === cancelSymbol)).toBe("cancel");
  });
});

describe("confirmPrompt", () => {
  const fakeDeps = (answer: boolean | symbol): { deps: ConfirmDeps; calls: Array<{ message: string; initial: boolean }> } => {
    const calls: Array<{ message: string; initial: boolean }> = [];
    return {
      calls,
      deps: {
        ask: (message, initial) => {
          calls.push({ message, initial });
          return Promise.resolve(answer);
        },
        isCancel: (v) => typeof v === "symbol",
      },
    };
  };

  it("yes path", async () => {
    const { deps } = fakeDeps(true);
    await expect(confirmPrompt("Start download?", { initial: true, err: new MemoryStream() }, deps)).resolves.toBe("yes");
  });

  it("no path", async () => {
    const { deps } = fakeDeps(false);
    await expect(confirmPrompt("Start download?", { initial: true, err: new MemoryStream() }, deps)).resolves.toBe("no");
  });

  it("cancel path (Ctrl+C) resolves as cancel, not an exception", async () => {
    const { deps } = fakeDeps(Symbol("clack:cancel"));
    await expect(confirmPrompt("Start download?", { initial: true, err: new MemoryStream() }, deps)).resolves.toBe("cancel");
  });

  it("forwards message, initial value and the err stream to clack", async () => {
    const { deps, calls } = fakeDeps(true);
    const err = new MemoryStream();
    let seenErr: NodeJS.WritableStream | undefined;
    const spyDeps: ConfirmDeps = {
      ask: (message, initial, stream) => {
        seenErr = stream;
        return deps.ask(message, initial, stream);
      },
      isCancel: deps.isCancel,
    };
    await confirmPrompt("Proceed?", { initial: false, err }, spyDeps);
    expect(calls).toEqual([{ message: "Proceed?", initial: false }]);
    expect(seenErr).toBe(err);
  });
});
