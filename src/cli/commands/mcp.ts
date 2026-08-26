import { homedir } from "node:os";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Config } from "../../lib/config.js";
import { createMcpServer } from "../../mcp/server.js";

export interface McpArgs {
  /** Mirror database path (already resolved via --db > config > default). */
  dbPath: string;
  config: Config;
}

/**
 * `mcp` command: serve the mirror to MCP clients over stdio (ADR-0007).
 * stdout is the JSON-RPC protocol channel, so this command never touches the
 * ui facade. Long-running like `serve`: the handle owns the lazily-opened
 * store and closes it on SIGINT / client disconnect. Startup never blocks on
 * the mirror's existence — read tools guide the agent to call `sync` first.
 */
export async function runMcp(args: McpArgs): Promise<void> {
  const handle = createMcpServer({
    dbPath: args.dbPath,
    home: homedir(),
    config: args.config,
  });
  await handle.server.connect(new StdioServerTransport());
  process.on("SIGINT", () => {
    void handle.close().finally(() => process.exit(0));
  });
}
