/**
 * proxy.ts — Stdio↔HTTP bridge for MCP clients that require command/args (e.g. Claude Desktop).
 *
 * Usage:
 *   npx tsx proxy.ts --port 3001 --token <token>
 *
 * This tiny proxy reads JSON-RPC from stdin, forwards to the running DOMShell MCP server
 * over HTTP, and writes responses back to stdout. It does NOT run any MCP logic itself.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const args = process.argv.slice(2);

function flag(name: string, fallback: string): string {
  const idx = args.indexOf(name);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : fallback;
}

const port = flag("--port", "3001");
const token = flag("--token", "");

const serverUrl = new URL(`http://127.0.0.1:${port}/mcp`);
if (token) serverUrl.searchParams.set("token", token);

// Startup identity check (2.0.9 hardening). Before relaying, probe the server with
// a one-shot `initialize` and log which DOMShell instance we actually reached —
// version + endpoint — to stderr. Previously the proxy relayed blindly to whatever
// squatted the port, so a stale/wrong server (e.g. a native 2.0.8 squatting :3001
// while the intended 2.0.9 container ran elsewhere) was silently relayed to. Now a
// version mismatch is visible in the proxy's own startup log. Best-effort: a probe
// failure never blocks the relay.
async function logServerIdentity(): Promise<void> {
  try {
    const resp = await fetch(serverUrl.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: "proxy-identity-probe", method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "domshell-proxy-probe", version: "0" } },
      }),
    });
    const text = await resp.text(); // may be JSON or SSE ("data: {...}")
    const m = text.match(/"serverInfo"\s*:\s*\{[^}]*"version"\s*:\s*"([^"]+)"/);
    const ver = m ? m[1] : "unknown";
    process.stderr.write(`[domshell-proxy] relaying to DOMShell v${ver} at ${serverUrl.origin} (token ${token ? "set" : "MISSING"})\n`);
  } catch (e: any) {
    process.stderr.write(`[domshell-proxy] WARNING: could not identify a DOMShell server at ${serverUrl.origin}: ${e?.message ?? e}\n`);
  }
}
await logServerIdentity();

const stdio = new StdioServerTransport();
const http = new StreamableHTTPClientTransport(serverUrl);

// Requests relayed to the server that haven't been answered yet, so shutdown can
// let them finish before exiting.
const pending = new Set<string | number>();

// Bridge: stdio → http, http → stdio
stdio.onmessage = (msg) => {
  if ("method" in msg && "id" in msg) pending.add(msg.id);
  return http.send(msg);
};
http.onmessage = (msg) => {
  if (!("method" in msg) && "id" in msg && msg.id !== undefined) pending.delete(msg.id);
  return stdio.send(msg);
};
// Each transport's close() fires its own onclose, so without a guard closing
// either side recurses forever (stdio → http → stdio → …). Latent until 2.0.12,
// because nothing ever closed the proxy's transports before.
let transportsClosing = false;
stdio.onclose = () => {
  if (transportsClosing) return;
  transportsClosing = true;
  void http.close();
};
http.onclose = () => {
  if (transportsClosing) return;
  transportsClosing = true;
  void stdio.close();
};

// Exit when the MCP client closes our stdin (2.0.12). StdioServerTransport only
// listens for stdin `data`/`error`, never `end`, and once the session is
// initialized the HTTP transport holds a long-lived GET /mcp stream open, which
// keeps Node alive. So without this the proxy never exited after its client
// disconnected, and clients that wait for the child process to exit (e.g. the
// Python MCP SDK's stdio_client, used by CLI-Anything's browser harness) hung
// on teardown of every call. In-flight requests get up to PENDING_GRACE_MS to
// be answered; then the HTTP transport is closed and the process exits.
// Deliberately does NOT terminate the server-side session (no DELETE /mcp).
const PENDING_GRACE_MS = 30_000;
const CLOSE_GRACE_MS = 2_000;
let shuttingDown = false;

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = Date.now() + PENDING_GRACE_MS;
  while (pending.size > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
  if (pending.size > 0) {
    process.stderr.write(`[domshell-proxy] stdin closed; exiting with ${pending.size} request(s) still unanswered after ${PENDING_GRACE_MS / 1000}s\n`);
  }
  // Exit even if close() stalls.
  setTimeout(() => process.exit(0), CLOSE_GRACE_MS).unref();
  try { await http.close(); } catch { /* exiting anyway */ }
  process.exit(0);
}

process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);

await stdio.start();
await http.start();
