#!/usr/bin/env node
/**
 * MCP server over stdio — for clients that launch the server as a local process.
 *
 * Works with Kiro, Claude Desktop/Code, Cursor, Gemini CLI, and the ChatGPT
 * desktop app / Codex CLI.
 *
 * NOTE: ChatGPT *web* cannot use stdio. It only connects to remote MCP servers
 * over HTTPS — use scripts/mcp-http.mjs for that. See docs/chatgpt-connector.md.
 *
 * Config for Kiro / Claude / Cursor:
 *   {
 *     "mcpServers": {
 *       "keywords-tracker": {
 *         "command": "node",
 *         "args": ["/absolute/path/to/Keywords-Tracker/scripts/mcp-server.mjs"]
 *       }
 *     }
 *   }
 *
 * Tool definitions live in scripts/lib/mcp-tools.mjs, shared with the HTTP transport.
 */

import { SERVER_INFO, PROTOCOL_VERSION, TOOLS, HANDLERS, callTool } from './lib/mcp-tools.mjs';

const READ_ONLY = process.argv.includes('--read-only');

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

const result = (id, value) => send({ jsonrpc: '2.0', id, result: value });
const rpcError = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function handleMessage(msg) {
  const { id, method, params } = msg;

  // Notifications carry no id and expect no response.
  if (id === undefined || id === null) return;

  switch (method) {
    case 'initialize':
      return result(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });

    case 'ping':
      return result(id, {});

    case 'tools/list':
      return result(id, { tools: TOOLS });

    case 'tools/call': {
      const name = params?.name;
      if (!HANDLERS[name]) return rpcError(id, -32602, `Unknown tool: ${name}`);
      const out = await callTool(name, params.arguments || {}, { readOnly: READ_ONLY });
      return result(id, out);
    }

    // Declared-but-empty capabilities keep permissive clients happy.
    case 'resources/list':
      return result(id, { resources: [] });
    case 'prompts/list':
      return result(id, { prompts: [] });

    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

let buffer = '';

/**
 * Messages are handled one at a time via this promise chain.
 *
 * Two reasons: responses stay in request order, and stdin ending cannot cut off
 * a tool call that is still awaiting SerpBear. Exiting on `end` without waiting
 * silently drops in-flight responses — harmless for a long-lived client that
 * keeps stdin open, but it loses output whenever input is piped in.
 */
let queue = Promise.resolve();
let stdinEnded = false;

function enqueue(task) {
  queue = queue.then(task, task);
  return queue;
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (data) => {
  buffer += data;
  let idx;
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;

    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      rpcError(null, -32700, 'Parse error');
      continue;
    }

    enqueue(async () => {
      try {
        await handleMessage(msg);
      } catch (err) {
        rpcError(msg?.id ?? null, -32603, err.message);
      }
    });
  }
});

process.stdin.on('end', () => {
  stdinEnded = true;
  // Drain whatever is still queued before exiting.
  enqueue(() => {
    if (stdinEnded) process.exit(0);
  });
});
