#!/usr/bin/env node
// @bevia/mcp — connect an MCP-capable AI app to the Bevia app on this computer.
//
// A stdio MCP server that passes every request to the Bevia app's own /mcp door on 127.0.0.1, with the key this
// computer's Bevia gave it. Bevia owns the tools and what they answer; this file owns only the connection.
//
// Pairing: in Bevia, Settings → Share your World → Your AI apps → Somewhere else → Another app: pair it with a one-time code → Show a code. Then either let the AI app call the
// `bevia_pair` tool with that port and code (every tool is listed from the start; until paired each answers with how to pair), or run
// `npx @bevia/mcp pair <port> <code>` once in a terminal. The key is saved in ~/.bevia/mcp.json (BEVIA_MCP_HOME
// overrides the folder). It talks only to 127.0.0.1. No dependencies.

import { mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { createHash, createHmac, randomBytes } from 'node:crypto';

const NOT_OPEN = "Bevia isn't open on this computer, or isn't installed yet. Get the free Bevia app at https://bevia.co, open it, then ask again.";
const VERSION = '0.1.5';
const HOME = process.env.BEVIA_MCP_HOME || join(homedir(), '.bevia');
const STATE_FILE = join(HOME, 'mcp.json');
const CALL_TIMEOUT_MS = 300_000;
const PAIR_HOW = 'In Bevia, open Settings → Share your World → Your AI apps, open Somewhere else → "Another app: pair it with a one-time code", choose how long the key lasts, and press Show a code. Then give me the port and the code.';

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

/** PROVE IT IS BEVIA before the key goes (the same check Bevia's Obsidian, Logseq and VS Code plugins
 *  make). Another program could sit on Bevia's port and collect the key. So first the program on the port must answer a
 *  fresh random value with an HMAC keyed by the key's digest, which only the Bevia that issued the key holds. Only a
 *  digest of that digest crosses, never the key. Any other answer, or none, and the key stays here. */
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
async function engineProves(port, key) {
  try {
    const nonce = randomBytes(32).toString('hex');
    const keyHash = sha256(key);
    const res = await fetch(`http://127.0.0.1:${port}/prove?key=${sha256(keyHash)}&nonce=${nonce}`, { signal: AbortSignal.timeout(10_000) });
    // 404: the program on the port says it never issued this key (it ended, or another World is open). Say so, as a
    // dead key did before this check; the key itself still never left.
    if (res.status === 404) return 'unknown';
    const proof = res.status === 200 ? (await res.json())?.proof : null;
    const want = createHmac('sha256', keyHash).update(`bevia-proof/v1:${nonce}`).digest('hex');
    return typeof proof === 'string' && proof.length === want.length && proof === want ? 'yes' : 'no';
  } catch { return 'no'; }
}

const PAIR_ERRORS = {
  code_mismatch: 'That code does not match. Check it, or press Show a code again for a fresh one.',
  code_expired: 'That code has expired. Press Show a code again in Bevia for a fresh one.',
  no_active_code: 'Bevia is not waiting for a code right now. Press Show a code in Settings → Share your World → Your AI apps → Somewhere else → Another app: pair it with a one-time code.',
  reserved_kind: 'Use a code from Settings → Share your World → Your AI apps → Somewhere else → Another app: pair it with a one-time code (a code from another card will not work here).',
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
    description: `Connect this AI app to Bevia on this computer, once. Use it when another Bevia tool says this app is not paired, or its key no longer works. ${PAIR_HOW} Call this with the port and code the person reads you. Returns one line: paired, or why Bevia refused the code. It reads nothing from the record; to see whether Bevia is open and paired, use bevia_status.`,
    inputSchema: { type: 'object', properties: { port: { type: 'string', description: 'The port number Bevia shows on the pairing card, digits only (for example 55641).' }, code: { type: 'string', description: 'The one-time code Bevia shows on the same card, exactly as shown. It works once.' } }, required: ['port', 'code'] },
  },
  {
    name: 'bevia_status',
    description: 'Check the connection: whether Bevia is open on this computer, which World is open, how far reading has got, and whether this AI app is paired. Use it when a Bevia tool fails or before your first call. Returns a short plain-text report of those four things and, when something is wrong, the one step that fixes it. It reads nothing from the record: for anything about the person use bevia_ask, bevia_brief or bevia_check.',
    inputSchema: { type: 'object', properties: {} },
  },
];
// The tools Bevia itself answers, listed even before pairing or while Bevia is closed. Some AI apps read the tool
// list once, when the chat starts, and never again, so a list that grew only after pairing would leave them with
// pair and status alone. Until paired (or while Bevia is closed) each one answers with how to pair or open Bevia;
// once paired, Bevia answers, and Bevia's own list (fuller descriptions) is what apps that do refresh receive.
const STR = (description) => ({ type: 'string', description });
const LIMIT = { type: 'number', description: 'How many understandings to return: about 8 by default, at most 20.' };
// Each says when to use it and when another tool fits better, so an AI app picks the right one (founder 2026-12-08,
// "Yes, fix them", on Glama's review: "an agent could easily misselect between ask and brief or check").
const BEVIA_TOOLS = [
  {
    name: 'bevia_ask',
    description: `Answer a question about the person from their own record. Use it when they ask what they decided, said, planned or know about something ("What did I decide about the pricing page?"). Bevia finds what answers it by meaning across their conversations, documents and feeds, and returns those understandings, each with its source and date, plus what it could not find; you write the answer from them. Before starting a task, use bevia_brief instead; to test a statement or plan, use bevia_check. ${CITE}`,
    inputSchema: { type: 'object', properties: { question: STR('The question, in plain words, as the person would ask it.'), limit: LIMIT }, required: ['question'] },
  },
  {
    name: 'bevia_brief',
    description: `Get background from the person's record before you start working on something for them ("Brief me before we work on the pricing page"). Describe the work in a full sentence (subject, people, project); Bevia returns the understandings that bear on it, each with its source and date, and any disagreement the record already holds. It answers no question: for a direct question use bevia_ask; to test a statement or plan use bevia_check. ${CITE}`,
    inputSchema: { type: 'object', properties: { prompt: STR('What you are about to work on, in a full sentence: the subject, the people, the project.'), limit: LIMIT }, required: ['prompt'] },
  },
  {
    name: 'bevia_check',
    description: `Test a claim, plan or piece of reasoning against the person's record ("Check this plan against what I've actually said"). State it in a full sentence; Bevia returns the related evidence, each with its source and date, and the disagreements the record already holds. Bevia does not judge it: you decide whether the evidence supports it, contradicts it, or is not enough to tell. For an open question use bevia_ask; for background before a task use bevia_brief. ${CITE}`,
    inputSchema: { type: 'object', properties: { claim: STR('The claim, plan or reasoning to test, in a full sentence: who or what it is about, what it says, and any time or scope.'), limit: LIMIT }, required: ['claim'] },
  },
  {
    name: 'bevia_coach',
    description: `A thinking partner drawing on the person's record, for when they are working something through and want to be challenged, not answered ("Coach me on getting a second person approved"). Pass what they said, word for word; Coach replies with a short line and one question worth answering next, and, when they want advice, two or three options with the understandings each rests on. It advises and never decides; its words are Bevia's, never the person's. Uses the person's AI once per turn, within their own limit. For facts from the record use bevia_ask. ${CITE}`,
    inputSchema: { type: 'object', properties: { message: STR('What the person said, word for word.') }, required: ['message'] },
  },
  {
    name: 'bevia_keep',
    description: 'Save something into the person\'s record when they ask you to remember it ("Keep this"), or to keep this conversation. Pass `text` for one note, or `conversation` for turns with who said each; use the same `thread_id` to add to one conversation later. Words are kept as said and credited to whoever said them: the person\'s as theirs, an AI\'s as that AI\'s. Bevia reads it like any chat, and it can then be found with bevia_ask. Returns how many entries were kept and the thread they were kept under. It only adds: it never changes or removes anything already in the record. Pass either text or conversation, not both. To look something up, use bevia_ask instead.',
    inputSchema: { type: 'object', properties: {
      text: STR('One note to keep (or use conversation).'),
      source_url: STR('The web page this was taken from (http or https only), kept as its link (optional).'),
      source_title: STR("That page's title (optional)."),
      conversation: { type: 'array', description: 'Turns of a conversation to keep, in order (or use text).', items: { type: 'object', properties: { speaker: STR("Who said it: 'user' for the person, or the AI's name."), text: STR('What they said.'), emitted_at: STR('When it was said, as an ISO timestamp (optional).') }, required: ['text'] } },
      thread_id: STR('A stable id for this conversation, so later keeps join it (optional; one is made if absent).'),
      source_platform: STR("Where this came from: your app's own name, for example 'Claude Desktop' (optional)."),
    } },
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
  // The key is sent only to a program that proves it is the Bevia that issued it.
  const proved = await engineProves(port, state.key);
  if (proved === 'unknown') { keyRejected = true; send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }); return { unpaired: true }; }
  if (proved !== 'yes') { log(`the program on port ${port} could not prove it is Bevia; the key was not sent`); return { down: true }; }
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
