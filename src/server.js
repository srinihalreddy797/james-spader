// Local web UI for the agent. Listens on 127.0.0.1 only and refuses requests from other sites.
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTurn, trimHistory } from './agent.js';
import { makeOllama, makeRouter, SYSTEM_PROMPT } from './ollama.js';
import { makeMemory } from './memory.js';
import { makeMediaTools, makeFileFinderTools } from './pc.js';
import { makeRoutines } from './routines.js';
import { makeYouTubeTools } from './youtube.js';
import { makeSettings } from './settings.js';
import { makeAnnouncer } from './announcer.js';
import { makeMessages } from './messages.js';
import { makeReminders } from './reminders.js';
import { makeBrief } from './brief.js';
import { readNotifications, defaultDbPath } from './notifications.js';
import { makeFileTools, makePowerShellTool } from './tools.js';
import { makeDesktopTools } from './desktop.js';
import { makeWhatsAppTools } from './whatsapp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, '..', 'public');
const LOCAL_HOST = /^(127\.0\.0\.1|localhost)(:\d+)?$/;
const LOCAL_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const VOICE_URL = 'http://127.0.0.1:7879/';

const PROJECT = path.join(here, '..');

export function createApp({
  askModel,
  root = process.cwd(),
  memory = makeMemory({ file: path.join(PROJECT, 'memory.json') }),
  routinesFile = path.join(PROJECT, 'routines.json'),
  searchRoots,
  extraTools = {},
  settingsFile = path.join(PROJECT, 'settings.json'),
  remindersFile = path.join(PROJECT, 'reminders.json'),
  notificationsDb = defaultDbPath(),
  readNotes = readNotifications,
  fetchImpl = fetch,
  ps,
  log = () => {},
}) {
  const tools = {};
  const routines = makeRoutines({ file: routinesFile, getTools: () => tools });
  const settings = makeSettings({ file: settingsFile });
  const announcer = makeAnnouncer();
  const messages = makeMessages({ settings, announcer, dbPath: notificationsDb, read: readNotes, log });
  const reminders = makeReminders({ file: remindersFile, announcer, log, ...(ps ? { ps } : {}) });
  const brief = makeBrief({ settings, reminders, dbPath: notificationsDb, read: readNotes, fetchImpl });
  Object.assign(tools, makeFileTools({ root }), makePowerShellTool(), makeDesktopTools(),
    makeWhatsAppTools({ contactsFile: path.join(PROJECT, 'contacts.json') }), memory.tools,
    makeMediaTools(), makeYouTubeTools(), makeFileFinderTools(searchRoots ? { roots: searchRoots } : {}), routines.tools,
    messages.tools, reminders.tools, brief, extraTools);
  const sessions = new Map();   // id -> { history, events, busy, waiting: Map(approvalId -> resolve) }

  const send = (res, status, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
  };

  const readBody = req => new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) { reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Bad JSON')); } });
  });

  function startTurn(session, text) {
    session.busy = true;
    const log = event => {
      if (event.reply !== undefined) console.log(`[rejected] ${event.text}\n  model wrote: ${event.reply}`);
      session.events.push(event);
    };
    runTurn({
      userText: text,
      // Recent conversation, so follow-ups like "send that to Rahul too" make sense.
      history: trimHistory(session.history),
      askModel,
      tools,
      approve: request => new Promise(resolve => {
        const id = randomUUID();
        session.waiting.set(id, resolve);
        log({ type: 'approval', id, ...request });
      }),
      onEvent: log,
    })
      .then(result => { session.history = result.messages; })
      .catch(err => log({ type: 'error', text: `Model error: ${err.message}` }))
      .finally(() => { session.busy = false; log({ type: 'idle' }); });
  }

  const server = http.createServer(async (req, res) => {
    if (!LOCAL_HOST.test(String(req.headers.host || ''))) return send(res, 403, { error: 'bad host' });
    if (req.headers.origin && !LOCAL_ORIGIN.test(req.headers.origin)) return send(res, 403, { error: 'bad origin' });

    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        return send(res, 200, await fs.readFile(path.join(PUBLIC, 'index.html')), 'text/html; charset=utf-8');
      }

      if (req.method === 'POST' && url.pathname === '/api/chat') {
        const { text, session: id } = await readBody(req);
        if (typeof text !== 'string' || !text.trim()) return send(res, 400, { error: 'empty message' });
        const sid = id || randomUUID();
        let session = sessions.get(sid);
        if (!session) {
          session = { history: [], events: [], busy: false, waiting: new Map() };
          sessions.set(sid, session);
        }
        if (session.busy) return send(res, 409, { error: 'still working on the last message' });
        startTurn(session, text.trim());
        return send(res, 200, { session: sid });
      }

      if (req.method === 'GET' && url.pathname === '/api/events') {
        const session = sessions.get(url.searchParams.get('session'));
        if (!session) return send(res, 404, { error: 'no such session' });
        const from = Number(url.searchParams.get('from') || 0);
        return send(res, 200, { events: session.events.slice(from), next: session.events.length, busy: session.busy });
      }

      // Things to say without being asked (new messages, reminders). ?from=N returns items from N on.
      if (req.method === 'GET' && url.pathname === '/api/announcements') {
        const from = url.searchParams.has('from') ? Number(url.searchParams.get('from')) : undefined;
        return send(res, 200, announcer.since(from));
      }

      // Spoken reply in the user's own voice, produced by the local voice server (voice/speak_server.py).
      if (req.method === 'POST' && url.pathname === '/api/speak') {
        const { text, speed } = await readBody(req);
        if (typeof text !== 'string' || !text.trim()) return send(res, 400, { error: 'no text' });
        const voiceBody = Number.isFinite(speed) ? { text, speed } : { text };
        let upstream;
        try {
          upstream = await fetch(VOICE_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(voiceBody),
            signal: AbortSignal.timeout(120_000),
          });
        } catch {
          return send(res, 503, { error: 'Voice server is not running' });
        }
        if (!upstream.ok) return send(res, 502, { error: 'Voice server failed' });
        const audio = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': audio.length, 'cache-control': 'no-store' });
        return res.end(audio);
      }

      if (req.method === 'POST' && url.pathname === '/api/approve') {
        const { session: sid, id, allow } = await readBody(req);
        const session = sessions.get(sid);
        const resolve = session?.waiting.get(id);
        if (!resolve) return send(res, 404, { error: 'no such approval' });
        session.waiting.delete(id);
        resolve(allow === true);
        return send(res, 200, { ok: true });
      }

      send(res, 404, { error: 'not found' });
    } catch (err) {
      send(res, 400, { error: err.message });
    }
  });

  return { server, tools, routines, memory, settings, announcer, messages, reminders };
}

// Start the real server only when this file is run directly, not when a test imports it.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.ULTRON_PORT || 7878);
  let app;
  const system = async () => SYSTEM_PROMPT + await app.memory.promptBlock() + await app.routines.promptBlock()
    + await app.messages.promptBlock() + `\nIt is now ${new Date().toLocaleString()}.`;
  const smartModel = process.env.ULTRON_MODEL || 'gemma3:12b';
  const fastModel = process.env.ULTRON_FAST_MODEL || 'gemma3:4b';  // set to "off" to always use the big model
  const askModel = makeRouter({
    smart: makeOllama({ model: smartModel, system }),
    fast: fastModel === 'off' ? null : makeOllama({ model: fastModel, system }),
    onChoose: which => console.log(`[model] ${which === 'fast' ? fastModel : smartModel}`),
  });
  app = createApp({ askModel, root: process.env.ULTRON_ROOT || process.cwd(), log: console.log });
  app.messages.start();
  app.reminders.start();
  app.server.listen(port, '127.0.0.1', () => console.log(`Listening on http://127.0.0.1:${port}`));
}
