import { spawn } from "node:child_process";

/**
 * Best-effort "open in the default browser" for `dumpsiren serve --open`.
 * The opener command depends on the platform; anything that fails is
 * swallowed — opening a browser must never crash the server.
 */

export interface OpenCommand {
  cmd: string;
  args: string[];
}

/** Platform opener commands; null for platforms with no standard opener. */
export function openCommandFor(platform: NodeJS.Platform, url: string): OpenCommand | null {
  switch (platform) {
    case "darwin":
      return { cmd: "open", args: [url] };
    case "win32":
      // `start` is a cmd builtin, not an executable — cmd /c start "" <url>
      return { cmd: "cmd", args: ["/c", "start", "", url] };
    case "linux":
      return { cmd: "xdg-open", args: [url] };
    default:
      return null;
  }
}

/** Fire-and-forget open; never throws, never blocks. */
export function openBrowser(url: string, platform: NodeJS.Platform = process.platform): void {
  const command = openCommandFor(platform, url);
  if (command === null) return;
  try {
    const child = spawn(command.cmd, command.args, { stdio: "ignore", detached: true });
    // xdg-open missing, sandboxed platform, etc. — best-effort by design
    child.on("error", () => {});
    child.unref();
  } catch {
    // spawn itself threw (rare) — still best-effort
  }
}
