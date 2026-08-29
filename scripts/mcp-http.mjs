#!/usr/bin/env node
/**
 * MCP server over Streamable HTTP — for ChatGPT web developer-mode connectors.
 *
 * ChatGPT web cannot start a local stdio process; it only connects to remote MCP
 * servers reachable over HTTPS. This exposes the same nine tools over HTTP so it
 * can, with no third-party bridge.
 *
 * Transport: the MCP Streamable HTTP binding — a single endpoint handling
 * POST (JSON-RPC in, JSON or SSE out), GET (server->client stream) and DELETE
 * (end session). Responses are plain JSON unless the client asks for
 * text/event-stream, in which case the same message is delivered as one SSE event.
 *
 * SECURITY — read this before exposing it.
 *   ChatGPT permits "No Authentication" connectors, but this server can add and
 *   delete keywords, so an open endpoint would hand that to anyone who found the
 *   URL. Two protections are provided:
 *
 *     --token <secret>   Mounts the endpoint at /mcp/<secret> and also accepts
 *                        Authorization: Bearer <secret>. The URL itself becomes
 *                        the credential, so treat it like a password.
 *     --read-only        Refuses add_keywords and refresh_rankings. Recommended
 *                        whenever the server is reachable from the internet.
 *
 *   A token is generated automatically if you do not supply one. Always put this
 *   behind HTTPS — a tunnel (Cloudflare Tunnel, ngrok) or a reverse proxy.
 *
 * Usage:
 *   node scripts/mcp-http.mjs --port 8788 --read-only
 *   node scripts/mcp-http.mjs --port 8788 --token my-long-secret
 *
 * Then expose it over HTTPS and add the printed URL in
 * ChatGPT -> Settings -> Apps & Connectors -> Advanced -> developer mode.
 */

import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { SERVER_INFO, PROTOCOL_VERSION, TOOLS, HANDLERS, callTool } from './lib/mcp-tools.mjs';

/* ---------------------------------------------------------------------- args */

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const eq = key.indexOf('=');
    if (eq !== -1) { flags[key.slice(0, eq)] = key.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) flags[key] = true;
    else { flags[key] = next; i++; }
  }
  return flags;
}

const flags = parseArgs(process.argv.slice(2));

if (flags.help) {
  console.log(`Usage: node scripts/mcp-http.mjs [options]

  --port <n>        Port to listen on (default 8788)
  --host <addr>     Bind address (default 127.0.0.1; use 0.0.0.0 behind a proxy)
  --token <secret>  Shared secret. Auto-generated if omitted. Use "none" to disable
                    (unsafe — only for a trusted local network).
  --read-only       Refuse tools that change state. Recommended when public.
  --help
`);
  process.exit(0);
}

const PORT = Number(flags.port) || 8788;
const HOST = flags.host ? String(flags.host) : '127.0.0.1';
const READ_ONLY = !!flags['read-only'];
const TOKEN = flags.token === 'none' ? null
  : (typeof flags.token === 'string' ? flags.token : randomBytes(24).toString('hex'));

const MCP_PATH = TOKEN ? `/mcp/${TOKEN}` : '/mcp';

/* ------------------------------------------------------------------- helpers */

/** Constant-time compare that tolerates differing lengths. */
function secretsMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function authorised(req, url) {
  if (!TOKEN) return true;
  // Either the secret path or a bearer header is acceptable.
  if (url.pathname === MCP_PATH) return true;
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return secretsMatch(auth.slice(7).trim(), TOKEN);
  return false;
}

const sessions = new Set();

function readBody(req, limitBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) { reject(new Error('request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

/** Deliver a single JSON-RPC message as one SSE event, per the Streamable HTTP binding. */
function sendSse(res, body, extraHeaders = {}) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    ...extraHeaders,
  });
  res.write(`event: message\ndata: ${JSON.stringify(body)}\n\n`);
  res.end();
}

/* ------------------------------------------------------------- JSON-RPC core */

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

/** Returns a response object, or null for notifications (which get 202). */
async function handleRpc(msg, ctx) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  switch (method) {
    case 'initialize': {
      const sid = randomBytes(16).toString('hex');
      sessions.add(sid);
      ctx.newSessionId = sid;
      return isNotification ? null : rpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { ...SERVER_INFO, readOnly: READ_ONLY },
      });
    }

    case 'notifications/initialized':
      return null;

    case 'ping':
      return isNotification ? null : rpcResult(id, {});

    case 'tools/list':
      return isNotification ? null : rpcResult(id, {
        tools: READ_ONLY ? TOOLS.filter((t) => !['add_keywords', 'refresh_rankings'].includes(t.name)) : TOOLS,
      });

    case 'tools/call': {
      if (isNotification) return null;
      const name = params?.name;
      if (!HANDLERS[name]) return rpcErr(id, -32602, `Unknown tool: ${name}`);
      const out = await callTool(name, params?.arguments || {}, { readOnly: READ_ONLY });
      if (out.unknown) return rpcErr(id, -32602, `Unknown tool: ${name}`);
      return rpcResult(id, out);
    }

    case 'resources/list':
      return isNotification ? null : rpcResult(id, { resources: [] });
    case 'prompts/list':
      return isNotification ? null : rpcResult(id, { prompts: [] });

    default:
      return isNotification ? null : rpcErr(id, -32601, `Method not found: ${method}`);
  }
}

/* -------------------------------------------------------------------- server */

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  // Permissive CORS: ChatGPT calls server-to-server, but browser-based
  // inspectors (e.g. MCP Inspector) need preflight to succeed.
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id',
  };

  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }

  // Unauthenticated liveness probe, useful for tunnels and uptime checks.
  if (url.pathname === '/healthz') {
    return sendJson(res, 200, { ok: true, server: SERVER_INFO.name, readOnly: READ_ONLY }, cors);
  }

  const onMcpPath = url.pathname === MCP_PATH || url.pathname === '/mcp';
  if (!onMcpPath) return sendJson(res, 404, { error: 'Not found' }, cors);

  if (!authorised(req, url)) {
    return sendJson(res, 401, {
      error: 'Unauthorized. Use the full /mcp/<token> URL or send Authorization: Bearer <token>.',
    }, cors);
  }

  // Ends a session.
  if (req.method === 'DELETE') {
    const sid = req.headers['mcp-session-id'];
    if (sid) sessions.delete(sid);
    res.writeHead(204, cors);
    res.end();
    return;
  }

  // Server-initiated stream. Nothing is pushed, but the stream is held open so
  // clients that require GET to succeed are satisfied.
  if (req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      ...cors,
    });
    res.write(': connected\n\n');
    const keepAlive = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => clearInterval(keepAlive));
    return;
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' }, cors);
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (err) {
    return sendJson(res, 413, rpcErr(null, -32600, err.message), cors);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return sendJson(res, 400, rpcErr(null, -32700, 'Parse error'), cors);
  }

  const wantsSse = String(req.headers.accept || '').includes('text/event-stream');
  const ctx = {};

  try {
    // A batch is a JSON array; a single call is an object.
    if (Array.isArray(parsed)) {
      const out = [];
      for (const m of parsed) {
        const r = await handleRpc(m, ctx);
        if (r) out.push(r);
      }
      const headers = { ...cors, ...(ctx.newSessionId ? { 'Mcp-Session-Id': ctx.newSessionId } : {}) };
      if (!out.length) { res.writeHead(202, headers); res.end(); return; }
      return wantsSse ? sendSse(res, out, headers) : sendJson(res, 200, out, headers);
    }

    const out = await handleRpc(parsed, ctx);
    const headers = { ...cors, ...(ctx.newSessionId ? { 'Mcp-Session-Id': ctx.newSessionId } : {}) };
    if (!out) { res.writeHead(202, headers); res.end(); return; } // notification
    return wantsSse ? sendSse(res, out, headers) : sendJson(res, 200, out, headers);
  } catch (err) {
    return sendJson(res, 500, rpcErr(parsed?.id ?? null, -32603, err.message), cors);
  }
});

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log(`MCP HTTP server listening on http://${shown}:${PORT}`);
  console.log(`  endpoint   ${MCP_PATH}`);
  console.log(`  mode       ${READ_ONLY ? 'read-only' : 'read/write'}`);
  console.log(`  tools      ${READ_ONLY ? TOOLS.length - 2 : TOOLS.length}`);
  if (TOKEN) {
    console.log(`\n  Local URL for testing:\n    http://${shown}:${PORT}${MCP_PATH}`);
    console.log('\n  Expose over HTTPS, then give ChatGPT the tunnel equivalent of that URL.');
    console.log('  The token is part of the URL — treat it like a password.');
  } else {
    console.log('\n  WARNING: no token. Anyone who can reach this port has full access.');
  }
  if (!READ_ONLY) {
    console.log('  TIP: add --read-only before exposing this to the internet.');
  }
});
