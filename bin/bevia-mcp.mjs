#!/usr/bin/env node
// @bevia/mcp — connect an MCP-capable AI app to the Bevia app on this computer.
//
// A stdio MCP server that passes every request to the Bevia app's own /mcp door on 127.0.0.1, with the key this
// computer's Bevia gave it. Bevia owns the tools and what they answer; this file owns only the connection.
//
// Pairing: in Bevia, Settings → Out of Bevia → Notes & AI apps → Another app? Pair it with a one-time code → Show a code. Then either let the AI app call the
// `bevia_pair` tool with that port and code (every tool is listed from the start; until paired each answers with how to pair), or run
// `npx @bevia/mcp pair <port> <code>` once in a terminal. The key is saved in ~/.bevia/mcp.json (BEVIA_MCP_HOME
// overrides the folder). It talks only to 127.0.0.1. No dependencies.

import { mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';

const NOT_OPEN = "Bevia isn't open on this computer, or isn't installed yet. Get the free Bevia app at https://bevia.co, open it, then ask again.";
const VERSION = '0.1.3';
const HOME = process.env.BEVIA_MCP_HOME || join(homedir(), '.bevia');
const STATE_FILE = join(HOME, 'mcp.json');
const CALL_TIMEOUT_MS = 300_000;
const PAIR_HOW = 'In Bevia, open Settings → Out of Bevia → Notes & AI apps, open "Another app? Pair it with a one-time code", choose how long the key lasts, and press Show a code. Then give me the port and the code.';

// ── saved pairing ────────────────────────────────────────────────────────────────────────────────────────────────
function readState() {
  try {
    const s = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    return s && typeof s.key === 'string' && s.key ? s : null;
  } catch { return null; }
}
function writeState(s) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(STATE_FILE, 0o600); } catch { /* best effort on Windows */ }
}

// ── where the Bevia app listens ──────────────────────────────────────────────────────────────────────────────────
/** The Bevia app's data folder on this computer (the shipped app's identifier). */
function appDataDir() {
  if (process.env.BEVIA_DATA_DIR) return process.env.BEVIA_DATA_DIR;
  if (platform() === 'darwin') return join(homedir(), 'Library', 'Application Support', 'com.bevia.capture');
  if (platform() === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'com.bevia.capture');
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'com.bevia.capture');
}
const validPort = (n) => Number.isInteger(n) && n > 0 && n < 65536;
/** The open World's port, read fresh: worlds.json names the open World and the engine writes its port beside it. */
function discoveredPort() {
  const dir = appDataDir();
  try {
    const reg = JSON.parse(readFileSync(join(dir, 'worlds.json'), 'utf8'));
    const active = reg?.active;
    if (typeof active === 'string' && active && !active.includes('..') && !isAbsolute(active)) {
      const p = Number(readFileSync(join(dir, active, 'engine-port'), 'utf8').trim());
      if (validPort(p)) return p;
    }
  } catch { /* fall through */ }
  try { const p = Number(readFileSync(join(dir, 'engine-port'), 'utf8').trim()); if (validPort(p)) return p; } catch { /* none */ }
  return 0;
}

// ── talking to Bevia ─────────────────────────────────────────────────────────────────────────────────────────────
async function post(port, path, body, key) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), CALL_TIMEOUT_MS);
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, json };
  } finally { clearTimeout(t); }
}

const PAIR_ERRORS = {
  code_mismatch: 'That code does not match. Check it, or press Show a code again for a fresh one.',
  code_expired: 'That code has expired. Press Show a code again in Bevia for a fresh one.',
  no_active_code: 'Bevia is not waiting for a code right now. Press Show a code in Settings → Out of Bevia → Notes & AI apps → Another app? Pair it with a one-time code.',
  reserved_kind: 'Use a code from Settings → Out of Bevia → Notes & AI apps → Another app? Pair it with a one-time code (a code from another card will not work here).',
};
/** Pair with a code from the one-time code card. Returns { ok, message }. */
async function pair(portIn, codeIn, appName) {
  const port = Number(String(portIn ?? '').trim());
  const code = String(codeIn ?? '').trim();
  if (!validPort(port)) return { ok: false, message: 'That port does not look right. Use the number next to "port" on the card.' };
  if (!code) return { ok: false, message: 'Enter the code shown on the card.' };
  let r;
  try {
    r = await post(port, '/pair', { code, name: appName || 'AI app (MCP)', kind: 'mcp' });
  } catch {
    return { ok: false, message: `Nothing answered on port ${port}. Is Bevia open?` };
  }
  const token = r.json?.token;
  if (r.status >= 200 && r.status < 300 && typeof token === 'string' && token) {
    writeState({ key: token, port, sensor_id: r.json?.sensor_id ?? null, paired_at: new Date().toISOString(), name: appName || null });
    return { ok: true, message: 'Paired with Bevia. Your AI app can ask your World now.' };
  }
  const err = r.json?.error;
  return { ok: false, message: PAIR_ERRORS[err] || `Bevia did not accept the code${err ? ` (${err})` : ` (HTTP ${r.status})`}.` };
}

// ── CLI: npx @bevia/mcp pair <port> <code> ──────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
if (argv[0] === 'pair') {
  const r = await pair(argv[1], argv[2], 'AI app (MCP)');
  process.stdout.write(r.message + '\n');
  process.exit(r.ok ? 0 : 1);
}
if (argv[0] === '--version' || argv[0] === '-v') { process.stdout.write(VERSION + '\n'); process.exit(0); }
if (argv[0] === '--help' || argv[0] === '-h') {
  process.stdout.write(`@bevia/mcp ${VERSION}\n\nAdd to your AI app as an MCP server:  npx -y @bevia/mcp\nPair once from a terminal (optional): npx @bevia/mcp pair <port> <code>\n\n${PAIR_HOW}\n`);
  process.exit(0);
}

// ── the stdio MCP server ─────────────────────────────────────────────────────────────────────────────────────────
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const log = (s) => process.stderr.write(`[bevia] ${s}\n`);
let clientName = null;
let keyRejected = false;

const CITE = 'Bevia answers from the person\'s own record: cite the source and date it gives for anything about them, and never present a guess as theirs.';
const LOCAL_TOOLS = [
  {
    name: 'bevia_pair',
    description: `Connect this AI app to Bevia on this computer. ${PAIR_HOW} Call this with the port and code the person reads you.`,
    inputSchema: { type: 'object', properties: { port: { type: 'string', description: 'The port number shown on the card' }, code: { type: 'string', description: 'The code shown on the card' } }, required: ['port', 'code'] },
  },
  {
    name: 'bevia_status',
    description: 'Is Bevia open, which World is it, and how far has reading got? Also says whether this AI app is paired.',
    inputSchema: { type: 'object', properties: {} },
  },
];
// The tools Bevia itself answers, listed even before pairing or while Bevia is closed. Some AI apps read the tool
// list once, when the chat starts, and never again, so a list that grew only after pairing would leave them with
// pair and status alone. Until paired (or while Bevia is closed) each one answers with how to pair or open Bevia;
// once paired, Bevia answers, and Bevia's own list (fuller descriptions) is what apps that do refresh receive.
const STR = (description) => ({ type: 'string', description });
const LIMIT = { type: 'number', description: 'How many understandings to return: about 8 by default, at most 20.' };
const BEVIA_TOOLS = [
  {
    name: 'bevia_ask',
    description: `What does my record say about this? Ask the person's record a question in plain words; Bevia returns the understandings that answer it, each with its source and date, and you write the answer. ${CITE}`,
    inputSchema: { type: 'object', properties: { question: STR('The natural-language question.'), limit: LIMIT }, required: ['question'] },
  },
  {
    name: 'bevia_brief',
    description: `What should I know before starting work on this? Bevia returns what the person's record holds that bears on it, with sources. ${CITE}`,
    inputSchema: { type: 'object', properties: { prompt: STR('What you are about to work on or discuss.'), limit: LIMIT }, required: ['prompt'] },
  },
  {
    name: 'bevia_check',
    description: `Does my record back this up, push back on it, or say nothing about it? ${CITE}`,
    inputSchema: { type: 'object', properties: { claim: STR('The claim, plan or reasoning to check.'), limit: LIMIT }, required: ['claim'] },
  },
  {
    name: 'bevia_coach',
    description: `What is the one question worth answering next? Pass what the person said, verbatim. ${CITE}`,
    inputSchema: { type: 'object', properties: { message: STR('What the person said, verbatim.') }, required: ['message'] },
  },
  {
    name: 'bevia_keep',
    description: 'Can you keep this in my record? Hand Bevia one entry (text) or the turns of this conversation to remember.',
    inputSchema: { type: 'object', properties: { text: STR('One entry to remember.'), thread_id: STR('Stable id for this conversation (optional).'), source_platform: STR("Where this came from: your app's own name.") } },
  },
];
const ALL_TOOLS = [...LOCAL_TOOLS, ...BEVIA_TOOLS];
const text = (id, t, isError = false) => send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) } });

/** Where to reach Bevia now: the saved port if it answers, else the open World's port. */
async function reach(state) {
  const tryPort = async (p) => {
    if (!validPort(p)) return false;
    try { const r = await fetch(`http://127.0.0.1:${p}/health`, { signal: AbortSignal.timeout(1500) }); return r.status > 0; } catch { return false; }
  };
  if (await tryPort(state.port)) return state.port;
  const p = discoveredPort();
  if (p && p !== state.port && (await tryPort(p))) { writeState({ ...state, port: p }); return p; }
  return 0;
}
function notPairedSay() {
  return keyRejected
    ? `This app's Bevia key no longer works: it ended, was turned off, or Bevia has a different World open. ${PAIR_HOW}`
    : `This AI app is not paired with Bevia yet. No Bevia app? Get it free at https://bevia.co and open it. ${PAIR_HOW}`;
}

/** Forward one request to Bevia; null when it could not be reached (the caller answers for itself). */
async function forward(msg) {
  const state = readState();
  if (!state || keyRejected) return { unpaired: true };
  const port = await reach(state);
  if (!port) return { down: true };
  try {
    const r = await post(port, '/mcp', msg, state.key);
    // 401 only: the key itself is dead. A refusal for this key (a tool it may not use) comes back as a tool reply.
    if (r.status === 401) { keyRejected = true; send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }); return { unpaired: true }; }
    return { reply: r.json };
  } catch { return { down: true }; }
}

async function handle(msg) {
  const { id, method } = msg ?? {};
  const isRequest = id !== undefined && id !== null;
  if (method === 'initialize') {
    clientName = msg.params?.clientInfo?.name ?? null;
    const f = await forward(msg);
    if (f.reply) return send(f.reply);
    return send({ jsonrpc: '2.0', id, result: {
      protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: 'bevia', version: VERSION },
      instructions: f.down ? NOT_OPEN : notPairedSay(),
    } });
  }
  if (method === 'ping') return isRequest && send({ jsonrpc: '2.0', id, result: {} });
  if (!isRequest) { await forward(msg).catch(() => {}); return; } // notifications: pass along when we can
  if (method === 'tools/call' && msg.params?.name === 'bevia_pair') {
    const a = msg.params?.arguments ?? {};
    const r = await pair(a.port, a.code, clientName ? `${clientName} (MCP)` : 'AI app (MCP)');
    if (r.ok) { keyRejected = false; send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }); }
    return text(id, r.message, !r.ok);
  }
  const f = await forward(msg);
  if (f.reply) {
    // Bevia's own list, with bevia_pair kept on it, so an app that reads the list once can still pair again later.
    const tools = method === 'tools/list' ? f.reply?.result?.tools : null;
    if (Array.isArray(tools) && !tools.some((t) => t?.name === 'bevia_pair')) f.reply.result.tools = [...tools, LOCAL_TOOLS[0]];
    return send(f.reply);
  }
  // Not reachable or not paired: list every tool anyway (some apps never read the list again), and say so honestly
  // when one is called.
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: ALL_TOOLS } });
  if (method === 'tools/call') return text(id, f.down ? NOT_OPEN : notPairedSay(), true);
  return send({ jsonrpc: '2.0', id, error: { code: -32601, message: f.down ? 'Bevia is not open' : 'not paired with Bevia' } });
}

const rl = createInterface({ input: process.stdin });
let chain = Promise.resolve();
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
  chain = chain.then(() => handle(msg)).catch((e) => { log(String(e?.message ?? e)); if (msg?.id != null) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'internal error' } }); });
});
rl.on('close', () => { chain.finally(() => process.exit(0)); });
log(readState() ? 'paired — passing requests to Bevia on this computer' : 'not paired yet — offering bevia_pair');
