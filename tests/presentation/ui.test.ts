import { describe, expect, it } from "vitest";
import { createUI, type TerminalCaps } from "../../src/cli/presentation/index.js";
import { MemoryStream } from "./helpers.js";

const interactiveCaps: TerminalCaps = { interactive: true, prompts: true, color: true, unicode: true };
const nonTtyCaps: TerminalCaps = { interactive: false, prompts: false, color: false, unicode: true };
const noColorCaps: TerminalCaps = { interactive: true, prompts: true, color: false, unicode: true };
const asciiCaps: TerminalCaps = { interactive: false, prompts: false, color: false, unicode: false };

const capsMatrix = { interactive: interactiveCaps, "non-TTY": nonTtyCaps, "no-color": noColorCaps };

const setup = (caps: TerminalCaps) => {
  const out = new MemoryStream();
  const err = new MemoryStream();
  return { out, err, ui: createUI({ out, err, caps }) };
};

describe("createUI — stream routing × caps matrix", () => {
  for (const [name, caps] of Object.entries(capsMatrix)) {
    it(`${name}: decorations go to err, stdout stays empty`, () => {
      const { out, err, ui } = setup(caps);
      ui.section("Search", `"Wish"`);
      ui.info("5 results");
      ui.muted("dim line");
      ui.success("done");
      ui.warning("careful");
      ui.error("failed", "root cause");
      ui.cancelled("Download cancelled");
      expect(out.text).toBe("");
      const text = err.stripped;
      expect(text).toContain("Search");
      expect(text).toContain(`"Wish"`);
      expect(text).toContain("5 results");
      expect(text).toContain("dim line");
      expect(text).toContain("done");
      expect(text).toContain("careful");
      expect(text).toContain("failed");
      expect(text).toContain("root cause");
      expect(text).toContain("Download cancelled");
    });

    it(`${name}: result() writes pure text to out, nothing to err`, () => {
      const { out, err, ui } = setup(caps);
      ui.result("plain result");
      expect(out.text).toBe("plain result\n");
      expect(err.text).toBe("");
    });

    it(`${name}: table defaults to err; target "out" goes to out with zero ANSI`, () => {
      const { out, err, ui } = setup(caps);
      ui.table(
        [{ header: "CID" }, { header: "TITLE" }],
        [["1", "大决战终章"]],
      );
      expect(err.stripped).toContain("CID");
      expect(err.stripped).toContain("大决战终章");
      expect(out.text).toBe("");

      const second = setup(caps);
      second.ui.table(
        [{ header: "CID" }, { header: "TITLE" }],
        [["1", "大决战终章"]],
        { target: "out" },
      );
      expect(second.out.stripped).toContain("大决战终章");
      expect(second.out.text).not.toContain("\u001b[");
      expect(second.err.text).toBe("");
    });
  }

  it("color caps emit ANSI; color=false emits zero ANSI", () => {
    const colored = setup(interactiveCaps);
    colored.ui.success("done");
    expect(colored.err.text).toContain("\u001b[");
    expect(colored.err.stripped).toContain("✓ done");

    for (const caps of [nonTtyCaps, noColorCaps]) {
      const { out, err, ui } = setup(caps);
      ui.section("Search", "hint");
      ui.success("done");
      ui.error("failed", "detail");
      ui.table([{ header: "T" }], [["x"]]);
      ui.result("r");
      expect(out.text).not.toContain("\u001b[");
      expect(err.text).not.toContain("\u001b[");
    }
  });

  it("unicode=false falls back to ASCII symbols", () => {
    const { err, ui } = setup(asciiCaps);
    ui.section("Search");
    ui.success("done");
    ui.error("failed");
    ui.cancelled("stop");
    const text = err.text;
    expect(text).toContain("* Search");
    expect(text).toContain("OK done");
    expect(text).toContain("ERR failed");
    expect(text).toContain("- stop");
    expect(text).not.toContain("✓");
    expect(text).not.toContain("◆");
  });

  it("error() indents multi-line detail", () => {
    const { err, ui } = setup(nonTtyCaps);
    ui.error("sync failed", "line one\nline two");
    expect(err.text).toContain("✗ sync failed\n");
    expect(err.text).toContain("    line one\n");
    expect(err.text).toContain("    line two\n");
  });
});

describe("createUI — spinner/progress in non-interactive caps", () => {
  it("spinner.update is a no-op; stop/fail write static lines to err", () => {
    const { err, ui } = setup(nonTtyCaps);
    const spinner = ui.spinner("Syncing");
    spinner.update("Albums 187 / 291");
    expect(err.text).toBe("");
    spinner.stop("Sync complete");
    expect(err.stripped).toContain("✓ Sync complete");

    const failing = ui.spinner("Syncing");
    failing.fail("Sync failed");
    expect(err.stripped).toContain("✗ Sync failed");
  });

  it("progress.update is a no-op; done/fail write static lines to err", () => {
    const { err, ui } = setup(nonTtyCaps);
    const progress = ui.progress("Downloading");
    progress.update(0.5, "12.4 MB");
    expect(err.text).toBe("");
    progress.done("Download complete");
    expect(err.stripped).toContain("✓ Download complete");

    const failing = ui.progress("Downloading");
    failing.fail("network error");
    expect(err.stripped).toContain("✗ network error");
  });
});

describe("createUI — spinner/progress in interactive caps", () => {
  it("stop writes a final ✓ line after clearing the animation", () => {
    const { err, ui } = setup(noColorCaps);
    const spinner = ui.spinner("Syncing SIREN metadata");
    spinner.update("Albums 187 / 291");
    spinner.stop("Sync complete · 898 songs");
    expect(err.stripped).toContain("✓ Sync complete · 898 songs");
  });

  it("fail writes a final ✗ line", () => {
    const { err, ui } = setup(noColorCaps);
    const spinner = ui.spinner("Syncing");
    spinner.fail("Sync failed");
    expect(err.stripped).toContain("✗ Sync failed");
  });

  it("progress done/fail write final lines; updates do not throw", () => {
    const { err, ui } = setup(noColorCaps);
    const progress = ui.progress("Downloading");
    progress.update(0);
    progress.update(0.42, "12.4 MB");
    progress.update(1);
    progress.done("Download complete · 1 song");
    expect(err.stripped).toContain("✓ Download complete · 1 song");

    const failing = ui.progress("Downloading");
    failing.update(0.1);
    failing.fail("connection reset");
    expect(err.stripped).toContain("✗ connection reset");
  });
});

describe("createUI — confirm gating", () => {
  it("throws when caps.prompts is false instead of silently reading stdin", async () => {
    const { ui } = setup(nonTtyCaps);
    await expect(ui.confirm("Start download?")).rejects.toThrow(/not an interactive terminal/);
  });
});
